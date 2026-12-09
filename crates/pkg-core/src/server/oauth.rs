//! OAuth for the server's `pkg-cli` public client: authorization code with PKCE (S256) and
//! `state`, answered on a loopback redirect (RFC 8252), then refresh and revocation.

use std::io::{BufRead, BufReader, Write};
use std::net::{TcpListener, TcpStream};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use base64::Engine;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use percent_encoding::percent_decode_str;
use serde::Deserialize;
use sha2::{Digest, Sha256};

use crate::server::api::OAuthDiscovery;
use crate::server::http::{ApiError, Http};
use crate::server::secrets::Tokens;
use crate::{Error, ErrorDetails, ErrorKind, Recovery};

/// How long login waits for the browser to come back.
pub(crate) const SIGN_IN_TIMEOUT: Duration = Duration::from_secs(300);

/// A PKCE verifier and its S256 challenge.
pub(crate) struct Pkce {
    pub verifier: String,
    pub challenge: String,
}

impl Pkce {
    pub(crate) fn new() -> Result<Pkce, Error> {
        let verifier = random_token()?;
        let challenge = URL_SAFE_NO_PAD.encode(Sha256::digest(verifier.as_bytes()));
        Ok(Pkce { verifier, challenge })
    }
}

/// 32 random bytes, base64url: a PKCE verifier or a `state` value.
pub(crate) fn random_token() -> Result<String, Error> {
    let mut bytes = [0u8; 32];
    getrandom::fill(&mut bytes)
        .map_err(|error| Error::internal(format!("no randomness for sign-in: {error}")))?;
    Ok(URL_SAFE_NO_PAD.encode(bytes))
}

/// The authorization request the browser opens.
pub(crate) fn authorization_url(
    discovery: &OAuthDiscovery,
    redirect_uri: &str,
    state: &str,
    challenge: &str,
) -> String {
    let encode = |value: &str| crate::server::http::segment(value);
    let separator = if discovery.authorization_endpoint.contains('?') { '&' } else { '?' };
    format!(
        "{}{separator}response_type=code&client_id={}&redirect_uri={}&scope={}&state={}&code_challenge={}&code_challenge_method=S256&resource={}",
        discovery.authorization_endpoint,
        encode(&discovery.cli.client_id),
        encode(redirect_uri),
        encode(&discovery.scopes.join(" ")),
        encode(state),
        encode(challenge),
        encode(&discovery.audience),
    )
}

/// What the authorization server sent back through the browser.
#[derive(Debug, Default, PartialEq, Eq)]
pub(crate) struct Callback {
    pub code: Option<String>,
    pub state: Option<String>,
    pub issuer: Option<String>,
    pub error: Option<String>,
    pub error_description: Option<String>,
}

impl Callback {
    /// The query of a request target such as `/callback?code=…&state=…`; `None` for any other
    /// path.
    pub(crate) fn parse(target: &str) -> Option<Callback> {
        let (path, query) = target.split_once('?').unwrap_or((target, ""));
        if path != "/callback" {
            return None;
        }
        let mut callback = Callback::default();
        for pair in query.split('&').filter(|pair| !pair.is_empty()) {
            let (name, value) = pair.split_once('=').unwrap_or((pair, ""));
            let value =
                percent_decode_str(&value.replace('+', " ")).decode_utf8_lossy().into_owned();
            match name {
                "code" => callback.code = Some(value),
                "state" => callback.state = Some(value),
                "iss" => callback.issuer = Some(value),
                "error" => callback.error = Some(value),
                "error_description" => callback.error_description = Some(value),
                _ => {}
            }
        }
        Some(callback)
    }

    /// The authorization code, once the answer is shown to belong to this request and issuer.
    pub(crate) fn code(self, state: &str, issuer: &str, origin: &str) -> Result<String, Error> {
        let refuse = |message: String| {
            Error::new(ErrorKind::Unauthenticated, message)
                .with_details(ErrorDetails {
                    server: Some(origin.to_string()),
                    ..Default::default()
                })
                .recover(Recovery::ServerLogin(origin.to_string()))
        };
        if self.state.as_deref() != Some(state) {
            return Err(refuse(
                "the browser returned an answer to another sign-in; nothing was saved".into(),
            ));
        }
        if let Some(error) = self.error {
            let reason = self.error_description.unwrap_or(error);
            return Err(refuse(format!("the server did not sign you in: {reason}")));
        }
        if self.issuer.as_deref() != Some(issuer) {
            return Err(refuse(format!(
                "the sign-in answer did not come from {issuer}; nothing was saved"
            )));
        }
        self.code
            .filter(|code| !code.is_empty())
            .ok_or_else(|| refuse("the server returned no authorization code".into()))
    }
}

/// The loopback listener the browser returns to.
pub(crate) struct Loopback {
    listener: TcpListener,
}

impl Loopback {
    pub(crate) fn bind() -> Result<Loopback, Error> {
        let listener = TcpListener::bind(("127.0.0.1", 0)).map_err(|error| {
            Error::precondition(format!("cannot listen on 127.0.0.1 for the sign-in: {error}"))
        })?;
        listener
            .set_nonblocking(true)
            .map_err(|error| Error::internal(format!("cannot wait for the sign-in: {error}")))?;
        Ok(Loopback { listener })
    }

    /// `http://127.0.0.1:<port>/callback`.
    pub(crate) fn redirect_uri(&self) -> Result<String, Error> {
        let port = self
            .listener
            .local_addr()
            .map_err(|error| Error::internal(format!("cannot read the sign-in port: {error}")))?
            .port();
        Ok(format!("http://127.0.0.1:{port}/callback"))
    }

    /// Answers requests until one reaches `/callback`, or `timeout` passes.
    pub(crate) fn wait(&self, timeout: Duration, server: &str) -> Result<Callback, Error> {
        let deadline = Instant::now() + timeout;
        loop {
            match self.listener.accept() {
                Ok((stream, _)) => {
                    if let Some(callback) = answer(stream, server) {
                        return Ok(callback);
                    }
                }
                Err(error) if error.kind() == std::io::ErrorKind::WouldBlock => {
                    if Instant::now() >= deadline {
                        return Err(Error::new(
                            ErrorKind::Unauthenticated,
                            format!(
                                "the browser did not finish signing in to {server} within {} minutes",
                                timeout.as_secs() / 60
                            ),
                        )
                        .recover(Recovery::ServerLogin(server.to_string())));
                    }
                    std::thread::sleep(Duration::from_millis(50));
                }
                Err(error) => {
                    return Err(Error::internal(format!("cannot wait for the sign-in: {error}")));
                }
            }
        }
    }
}

/// The page the browser shows after the loopback answers, in the server website's look. It loads
/// nothing: the browser is on 127.0.0.1, which has nothing else to serve.
const CALLBACK_PAGE: &str = include_str!("callback.html");

/// Reads one request and answers it; the callback's parameters when it was the callback.
fn answer(stream: TcpStream, server: &str) -> Option<Callback> {
    let _ = stream.set_nonblocking(false);
    let _ = stream.set_read_timeout(Some(Duration::from_secs(10)));
    let mut reader = BufReader::new(stream.try_clone().ok()?);
    let mut line = String::new();
    reader.read_line(&mut line).ok()?;
    let mut header = String::new();
    while reader.read_line(&mut header).is_ok_and(|read| read > 2) {
        header.clear();
    }
    let target = line.split_whitespace().nth(1).unwrap_or("/");
    let callback = Callback::parse(target);
    let (status, title, message) = match &callback {
        Some(found) if found.error.is_none() && found.code.is_some() => (
            "200 OK",
            "You’re signed in",
            format!(
                "pkg on the command line is signed in to {}. You can close this tab and return \
                 to the terminal.",
                escape(server.split_once("://").map_or(server, |(_, host)| host))
            ),
        ),
        Some(_) => ("200 OK", "Sign-in didn’t finish", "Return to the terminal to see why.".into()),
        None => ("404 Not Found", "Not found", "This address is only for signing in.".into()),
    };
    let page = CALLBACK_PAGE.replace("%TITLE%", title).replace("%MESSAGE%", &message);
    let mut stream = stream;
    let _ = write!(
        stream,
        "HTTP/1.1 {status}\r\nContent-Type: text/html; charset=utf-8\r\nContent-Length: {}\r\nCache-Control: no-store\r\nConnection: close\r\n\r\n{page}",
        page.len()
    );
    let _ = stream.flush();
    callback
}

fn escape(text: &str) -> String {
    text.replace('&', "&amp;").replace('<', "&lt;").replace('>', "&gt;")
}

#[derive(Deserialize)]
struct TokenResponse {
    access_token: String,
    #[serde(default)]
    refresh_token: Option<String>,
    #[serde(default)]
    expires_in: Option<u64>,
}

impl TokenResponse {
    fn tokens(self, previous_refresh: Option<String>) -> Tokens {
        Tokens {
            access_token: self.access_token,
            refresh_token: self.refresh_token.or(previous_refresh),
            expires_at: now_seconds() + self.expires_in.unwrap_or(3600),
        }
    }
}

pub(crate) fn now_seconds() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map_or(0, |elapsed| elapsed.as_secs())
}

/// Exchanges an authorization code for tokens.
pub(crate) fn exchange(
    http: &Http,
    discovery: &OAuthDiscovery,
    code: &str,
    verifier: &str,
    redirect_uri: &str,
) -> Result<Tokens, ApiError> {
    let response: TokenResponse = http.form(
        &discovery.token_endpoint,
        &[
            ("grant_type", "authorization_code"),
            ("code", code),
            ("redirect_uri", redirect_uri),
            ("client_id", &discovery.cli.client_id),
            ("code_verifier", verifier),
            ("resource", &discovery.audience),
        ],
    )?;
    Ok(response.tokens(None))
}

/// New tokens for a refresh token; the server may rotate the refresh token.
pub(crate) fn refresh(
    http: &Http,
    discovery: &OAuthDiscovery,
    refresh_token: &str,
) -> Result<Tokens, ApiError> {
    let response: TokenResponse = http.form(
        &discovery.token_endpoint,
        &[
            ("grant_type", "refresh_token"),
            ("refresh_token", refresh_token),
            ("client_id", &discovery.cli.client_id),
            ("resource", &discovery.audience),
        ],
    )?;
    Ok(response.tokens(Some(refresh_token.to_string())))
}

/// Revokes `token` (RFC 7009); the server answers success for a token it no longer knows.
pub(crate) fn revoke(
    http: &Http,
    discovery: &OAuthDiscovery,
    token: &str,
    hint: &str,
) -> Result<(), ApiError> {
    let _: serde_json::Value = http.form(
        &discovery.revocation_endpoint,
        &[("token", token), ("token_type_hint", hint), ("client_id", &discovery.cli.client_id)],
    )?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::server::api::OAuthClientRegistration;

    fn discovery() -> OAuthDiscovery {
        let client = |id: &str, redirect: &str| OAuthClientRegistration {
            client_id: id.into(),
            redirect_uri: redirect.into(),
        };
        OAuthDiscovery {
            audience: "https://pkg.example.com/api".into(),
            authorization_endpoint: "https://pkg.example.com/api/auth/oauth2/authorize".into(),
            cli: client("pkg-cli", "http://127.0.0.1/callback"),
            ios: client("pkg-ios", "pkg-server://oauth/callback"),
            issuer: "https://pkg.example.com/api/auth".into(),
            revocation_endpoint: "https://pkg.example.com/api/auth/oauth2/revoke".into(),
            scopes: vec!["server".into(), "offline_access".into()],
            token_endpoint: "https://pkg.example.com/api/auth/oauth2/token".into(),
        }
    }

    #[test]
    fn the_challenge_is_the_verifiers_s256_digest() {
        let pkce = Pkce::new().unwrap();
        assert_eq!(pkce.verifier.len(), 43);
        assert_eq!(
            pkce.challenge,
            URL_SAFE_NO_PAD.encode(Sha256::digest(pkce.verifier.as_bytes()))
        );
        assert_ne!(Pkce::new().unwrap().verifier, pkce.verifier);
    }

    #[test]
    fn the_authorization_request_carries_pkce_state_and_the_audience() {
        let url = authorization_url(&discovery(), "http://127.0.0.1:5000/callback", "st", "ch");
        assert!(url.starts_with("https://pkg.example.com/api/auth/oauth2/authorize?response_type=code&client_id=pkg-cli&"), "{url}");
        for part in [
            "redirect_uri=http%3A%2F%2F127.0.0.1%3A5000%2Fcallback",
            "scope=server%20offline_access",
            "state=st",
            "code_challenge=ch",
            "code_challenge_method=S256",
            "resource=https%3A%2F%2Fpkg.example.com%2Fapi",
        ] {
            assert!(url.contains(part), "{part} in {url}");
        }
    }

    #[test]
    fn an_answer_is_accepted_only_for_this_request_and_issuer() {
        let issuer = "https://pkg.example.com/api/auth";
        let callback = |query: &str| Callback::parse(&format!("/callback?{query}")).unwrap();
        let good = callback("code=abc&state=st&iss=https%3A%2F%2Fpkg.example.com%2Fapi%2Fauth");
        assert_eq!(good.code("st", issuer, "https://pkg.example.com").unwrap(), "abc");
        for query in [
            "code=abc&state=other&iss=https%3A%2F%2Fpkg.example.com%2Fapi%2Fauth",
            "code=abc&state=st",
            "code=abc&state=st&iss=https%3A%2F%2Fevil.example.com",
            "error=access_denied&error_description=Not+allowed&state=st",
        ] {
            let error = callback(query).code("st", issuer, "https://pkg.example.com").unwrap_err();
            assert_eq!(error.kind, ErrorKind::Unauthenticated, "{query}");
        }
        assert_eq!(Callback::parse("/favicon.ico"), None);
    }
}
