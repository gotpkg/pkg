//! The server's sign-in side: discovery, the `pkg-cli` client's authorization, token, and
//! revocation endpoints, and whose credential a request carries.

use base64::Engine;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use serde_json::{Value, json};
use sha2::{Digest, Sha256};

use super::http::{Request, Response, encode};
use super::{Code, Grant, Member, SignIn, State};

const CLI_CLIENT: &str = "pkg-cli";

/// Who a request comes from.
pub(super) enum Caller {
    Member(Member),
    /// An automation credential, restricted to these app IDs when there are any.
    Automation(Option<Vec<String>>),
}

impl State {
    fn issuer(&self) -> String {
        format!("{}/api/auth", self.origin)
    }

    fn audience(&self) -> String {
        format!("{}/api", self.origin)
    }

    pub(super) fn discovery(&self) -> Value {
        let endpoint = |path: &str| format!("{}/api/auth/oauth2/{path}", self.origin);
        json!({
            "origin": self.origin,
            "protocolVersions": [1],
            "updateProtocolVersions": [1],
            "signInMethods": ["passkey", "magic-link", "password"],
            "oauth": {
                "issuer": self.issuer(),
                "authorizationEndpoint": endpoint("authorize"),
                "tokenEndpoint": endpoint("token"),
                "revocationEndpoint": endpoint("revoke"),
                "audience": self.audience(),
                "scopes": ["server", "offline_access"],
                "cli": { "clientId": CLI_CLIENT, "redirectUri": "http://127.0.0.1/callback" },
                "ios": { "clientId": "pkg-ios", "redirectUri": "pkg-server://oauth/callback" },
            },
        })
    }

    /// The sign-in page, as if the person signed in at once: back to the loopback callback with
    /// a code, or with the error a refusal gets.
    pub(super) fn authorize(&mut self, request: &Request) -> Response {
        let redirect = request.param("redirect_uri").unwrap_or_default().to_string();
        let loopback = redirect
            .strip_prefix("http://127.0.0.1:")
            .and_then(|rest| rest.split_once('/'))
            .is_some_and(|(port, path)| port.parse::<u16>().is_ok() && path == "callback");
        if !loopback {
            return Response::problem(400, "request.invalid", "not pkg-cli's loopback callback");
        }
        let state = request.param("state").unwrap_or_default().to_string();
        let audience = self.audience();
        let scopes = request.param("scope").unwrap_or_default();
        let problem = [
            (request.param("response_type") == Some("code"), "response_type must be code"),
            (request.param("client_id") == Some(CLI_CLIENT), "client_id must be pkg-cli"),
            (request.param("code_challenge_method") == Some("S256"), "PKCE must use S256"),
            (request.param("code_challenge").is_some_and(|c| c.len() >= 43), "no PKCE challenge"),
            (request.param("resource") == Some(audience.as_str()), "resource is not the API"),
            (scopes.split(' ').any(|scope| scope == "server"), "scope must include server"),
            (scopes.split(' ').any(|scope| scope == "offline_access"), "no refresh token asked"),
            (!state.is_empty(), "state is missing"),
        ]
        .into_iter()
        .find(|(fine, _)| !fine)
        .map(|(_, problem)| problem);
        let issuer = self.issuer();
        let refusal = match (problem, self.faults.sign_in) {
            (Some(problem), _) => Some(("invalid_request", problem)),
            (None, SignIn::Deny) => Some(("access_denied", "you declined to let pkg sign in")),
            (None, _) => None,
        };
        let query = match refusal {
            Some((error, description)) => format!(
                "error={error}&error_description={}&state={}&iss={}",
                encode(description),
                encode(&state),
                encode(&issuer)
            ),
            None => {
                let code = self.secret("code");
                let challenge = request.param("code_challenge").unwrap_or_default().to_string();
                let email = self.sign_in_as.clone();
                let redirect_uri = redirect.clone();
                self.codes.insert(code.clone(), Code { challenge, redirect_uri, email });
                let state = match self.faults.sign_in {
                    SignIn::OtherState => "an-answer-to-another-sign-in".to_string(),
                    _ => state,
                };
                let issuer = match self.faults.sign_in {
                    SignIn::OtherIssuer => "https://impostor.example.com/api/auth".to_string(),
                    _ => issuer,
                };
                format!("code={}&state={}&iss={}", encode(&code), encode(&state), encode(&issuer))
            }
        };
        Response::redirect(format!("{redirect}?{query}"))
    }

    pub(super) fn token(&mut self, request: &Request) -> Response {
        let form = request.form();
        let field = |name: &str| form.get(name).map_or("", String::as_str);
        if field("client_id") != CLI_CLIENT {
            return Response::oauth_error("invalid_client", "unknown client");
        }
        if field("resource") != self.audience() {
            return Response::oauth_error(
                "invalid_target",
                "the resource is not this server's API",
            );
        }
        let email = match field("grant_type") {
            "authorization_code" => {
                let Some(code) = self.codes.remove(field("code")) else {
                    return Response::oauth_error("invalid_grant", "unknown or used code");
                };
                let challenge =
                    URL_SAFE_NO_PAD.encode(Sha256::digest(field("code_verifier").as_bytes()));
                if challenge != code.challenge || field("redirect_uri") != code.redirect_uri {
                    return Response::oauth_error("invalid_grant", "the code is not for this");
                }
                code.email
            }
            "refresh_token" => {
                let refreshed = self.refresh.remove(field("refresh_token"));
                match refreshed {
                    Some(email) if !self.faults.refuse_refresh => email,
                    _ => return Response::oauth_error("invalid_grant", "the session ended"),
                }
            }
            _ => return Response::oauth_error("unsupported_grant_type", "not supported"),
        };
        let tokens = self.log_in(&email);
        Response::json(
            200,
            &json!({
                "access_token": tokens.access,
                "token_type": "Bearer",
                "expires_in": 3600,
                "refresh_token": tokens.refresh,
                "scope": "server offline_access",
            }),
        )
    }

    pub(super) fn revoke(&mut self, request: &Request) -> Response {
        if self.faults.refuse_revocation {
            return Response::problem(503, "server.unavailable", "the server is overloaded");
        }
        let token = request.form().remove("token").unwrap_or_default();
        if let Some(email) = self.refresh.remove(&token) {
            self.access
                .values_mut()
                .filter(|grant| grant.email == email)
                .for_each(|grant| grant.revoked = true);
        }
        if let Some(grant) = self.access.get_mut(&token) {
            grant.revoked = true;
        }
        Response::empty(200)
    }

    /// The member or automation credential behind the request's bearer credential.
    pub(super) fn caller(&self, request: &Request) -> Result<Caller, Response> {
        let unauthenticated = || Response::problem(401, "auth.unauthenticated", "sign in again");
        let token = request.bearer().ok_or_else(unauthenticated)?;
        if let Some(apps) = self.automation.get(token) {
            return Ok(Caller::Automation(apps.clone()));
        }
        let grant: &Grant = self
            .access
            .get(token)
            .filter(|grant| !grant.expired && !grant.revoked)
            .ok_or_else(unauthenticated)?;
        self.member(&grant.email)
            .filter(|member| member.state == "active")
            .map(|member| Caller::Member(member.clone()))
            .ok_or_else(|| Response::problem(401, "member.inactive", "the account is disabled"))
    }

    /// A signed-in member; automation credentials only publish.
    pub(super) fn signed_in(&self, request: &Request) -> Result<Member, Response> {
        match self.caller(request)? {
            Caller::Member(member) => Ok(member),
            Caller::Automation(_) => Err(forbidden()),
        }
    }

    pub(super) fn administrator(&self, request: &Request) -> Result<Member, Response> {
        let member = self.signed_in(request)?;
        if member.role == "administrator" { Ok(member) } else { Err(forbidden()) }
    }

    /// An administrator, or an automation credential.
    pub(super) fn publisher(&self, request: &Request) -> Result<Caller, Response> {
        match self.caller(request)? {
            Caller::Member(member) if member.role != "administrator" => Err(forbidden()),
            caller => Ok(caller),
        }
    }
}

pub(super) fn forbidden() -> Response {
    Response::problem(403, "auth.forbidden", "administrators only")
}
