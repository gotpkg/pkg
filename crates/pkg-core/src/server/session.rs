//! Which server a request means, and the credential it is sent with.

use crate::server::api::{Api, ServerDiscovery};
use crate::server::connections::Connections;
use crate::server::http::{ApiError, Http};
use crate::server::oauth::{self, now_seconds};
use crate::server::origin::Origin;
use crate::server::secrets::{Tokens, Vault};
use crate::{Error, ErrorDetails, ErrorKind, Recovery, Settings};

/// The server protocol version this client speaks.
pub(crate) const PROTOCOL_VERSION: i64 = 1;

/// Access tokens this close to expiring are refreshed first.
const EXPIRY_MARGIN_SECONDS: u64 = 60;

/// The request's server, else `Settings::server_url`, else the saved default.
pub(crate) fn choose(settings: &Settings, requested: Option<&str>) -> Result<Origin, Error> {
    if let Some(url) = requested.or(settings.server_url.as_deref()) {
        return Origin::parse(url);
    }
    let connections = Connections::load(&settings.config_home)?;
    match connections.default {
        Some(origin) => Origin::parse(&origin),
        None => Err(Error::precondition(
            "no server is chosen: pkg has no saved login and none was named",
        )
        .recover(Recovery::ChooseServer)),
    }
}

/// An authenticated client for the chosen server.
pub(crate) struct Session {
    pub http: Http,
}

impl Session {
    pub(crate) fn open(settings: &Settings, requested: Option<&str>) -> Result<Session, Error> {
        let origin = choose(settings, requested)?;
        if let Some(token) = &settings.server_token {
            let http = Http::new(origin, Some(token.clone()), &settings.child_env)?;
            return Ok(Session { http });
        }
        let vault = Vault::new(settings.secrets.as_ref());
        let tokens = vault.read(origin.as_str())?.ok_or_else(|| not_logged_in(&origin))?;
        let tokens = if tokens.expires_at <= now_seconds() + EXPIRY_MARGIN_SECONDS {
            let renewed = renew(settings, &origin, &tokens)?;
            vault.write(origin.as_str(), &renewed)?;
            renewed
        } else {
            tokens
        };
        let http = Http::new(origin, Some(tokens.access_token), &settings.child_env)?;
        Ok(Session { http })
    }

    pub(crate) fn origin(&self) -> &Origin {
        self.http.origin()
    }

    pub(crate) fn api(&self) -> Api<'_> {
        Api::new(&self.http)
    }

    /// The server's error, in the terms of this crate.
    pub(crate) fn error(&self, error: ApiError) -> Error {
        from_api(self.origin(), error)
    }
}

fn not_logged_in(origin: &Origin) -> Error {
    Error::new(ErrorKind::Unauthenticated, format!("pkg is not logged in to {origin}"))
        .with_details(ErrorDetails { server: Some(origin.to_string()), ..Default::default() })
        .recover(Recovery::ServerLogin(origin.to_string()))
        .recover(Recovery::ServerToken)
}

/// Fresh tokens for an expired access token, through the saved refresh token.
fn renew(settings: &Settings, origin: &Origin, tokens: &Tokens) -> Result<Tokens, Error> {
    let refresh_token = tokens.refresh_token.as_deref().ok_or_else(|| expired(origin))?;
    let anonymous = Http::new(origin.clone(), None, &settings.child_env)?;
    let discovery = discover(&anonymous)?;
    oauth::refresh(&anonymous, &discovery.oauth, refresh_token).map_err(|error| match &error {
        ApiError::Problem(problem) if matches!(problem.status, 400 | 401) => expired(origin),
        _ => from_api(origin, error),
    })
}

fn expired(origin: &Origin) -> Error {
    Error::new(ErrorKind::Unauthenticated, format!("{origin} no longer accepts pkg's login"))
        .with_details(ErrorDetails { server: Some(origin.to_string()), ..Default::default() })
        .recover(Recovery::ServerLogin(origin.to_string()))
}

/// The server's discovery document, checked to be this server's and to speak protocol 1.
pub(crate) fn discover(http: &Http) -> Result<ServerDiscovery, Error> {
    let origin = http.origin();
    let discovery = Api::new(http).get_server().map_err(|error| from_api(origin, error))?;
    let refuse = |message: String| {
        Error::precondition(message)
            .with_details(ErrorDetails { server: Some(origin.to_string()), ..Default::default() })
    };
    if Origin::parse(&discovery.origin).ok().as_ref() != Some(origin) {
        return Err(refuse(format!(
            "{origin} says it is the server at {}; use that address",
            discovery.origin
        )));
    }
    if !discovery.protocol_versions.contains(&PROTOCOL_VERSION) {
        return Err(refuse(format!(
            "{origin} does not speak server protocol {PROTOCOL_VERSION}, which this pkg needs"
        )));
    }
    Ok(discovery)
}

/// A server's failure as this crate's error: what the status means for the person.
pub(crate) fn from_api(origin: &Origin, error: ApiError) -> Error {
    let details = |reason: Option<String>, status: Option<u16>| ErrorDetails {
        server: Some(origin.to_string()),
        reason,
        http_status: status,
        ..Default::default()
    };
    let problem = match error {
        ApiError::Transport(problem) => {
            return Error::unavailable(format!("cannot reach {origin}: {problem}"))
                .with_details(details(None, None))
                .recover(Recovery::RetryNetwork);
        }
        ApiError::Malformed { status, problem } => {
            return Error::unavailable(format!("{origin} answered, but {problem}"))
                .with_details(details(None, Some(status)))
                .recover(Recovery::RetryNetwork);
        }
        ApiError::Problem(problem) => problem,
    };
    let reason = (!problem.code.is_empty()).then(|| problem.code.clone());
    let message = format!("{origin}: {}", problem.detail);
    let error = match problem.status {
        400 | 413 | 415 | 422 => Error::invalid_argument(message),
        401 => Error::new(ErrorKind::Unauthenticated, message)
            .recover(Recovery::ServerLogin(origin.to_string()))
            .recover(Recovery::ServerToken),
        403 => Error::new(ErrorKind::PermissionDenied, message),
        404 => Error::not_found(message),
        409 => Error::new(ErrorKind::Conflict, message),
        410 | 411 => Error::precondition(message),
        408 | 429 | 500..=599 => Error::unavailable(message).recover(Recovery::RetryNetwork),
        _ => Error::unavailable(message),
    };
    error.with_details(details(reason, Some(problem.status)))
}
