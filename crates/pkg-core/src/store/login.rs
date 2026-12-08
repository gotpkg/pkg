//! Logging in to a store through the browser, and logging out.

use std::path::PathBuf;

use schemars::JsonSchema;
use serde::Serialize;

use crate::store::api::Api;
use crate::store::browser::Opener;
use crate::store::connections::{Connections, StoreConnection};
use crate::store::http::Http;
use crate::store::oauth::{self, Callback, Loopback, Pkce, SIGN_IN_TIMEOUT};
use crate::store::origin::Origin;
use crate::store::secrets::Vault;
use crate::store::session::{self, discover, from_api};
use crate::{Client, Error, ErrorDetails, Mode, Outcome, Progress, ReceiptStatus, StoreStep};

#[derive(Debug)]
pub struct StoreLoginRequest {
    /// The store's address, such as `https://pkg.example.com`.
    pub url: String,
    pub mode: Mode,
}

#[derive(Debug)]
pub struct StoreLogoutRequest {
    /// The store to log out of; `None` uses `Settings::store_url`, then the saved default.
    pub store: Option<String>,
    pub mode: Mode,
}

/// What logging in did, or would do.
#[derive(Clone, Debug, Serialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct LoginReceipt {
    pub status: ReceiptStatus,
    /// The store's origin.
    pub store: String,
    /// The store's display name.
    pub name: String,
    /// The account that signed in; null in a dry run.
    pub account: Option<StoreAccount>,
    /// Whether the store is (or would become) the default for commands that name none.
    pub default: bool,
    /// Where the connection is saved, without credentials.
    pub config: PathBuf,
    /// Where the tokens are kept, such as "the macOS Keychain".
    pub credential_store: String,
    /// The program that opens the sign-in page; null when none was found, in which case the
    /// address must be opened by hand.
    pub browser: Option<PathBuf>,
}

#[derive(Clone, Debug, Serialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct StoreAccount {
    pub email: String,
    pub name: String,
    /// `member` or `administrator`; other values may appear.
    pub role: String,
}

/// What logging out did, or would do.
#[derive(Clone, Debug, Serialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct LogoutReceipt {
    pub status: ReceiptStatus,
    pub store: String,
    /// Whether the store confirmed it revoked the login: `revoked`, `unconfirmed` (it could not
    /// be reached or refused; the local login is deleted anyway), `not-attempted` (a dry run, or
    /// no saved tokens).
    pub revocation: String,
    /// Why the revocation is unconfirmed.
    pub revocation_problem: Option<String>,
    /// Whether tokens were deleted from the credential store.
    pub secret_deleted: bool,
    /// Whether the connection was removed from `store.json`.
    pub connection_removed: bool,
    pub config: PathBuf,
}

impl Client {
    /// Signs in to a store through the browser and saves the connection: tokens in the credential
    /// store, the rest in `store.json`, as the default store. A dry run reads the store's
    /// discovery document and checks the credential store and browser, and opens nothing.
    ///
    /// # Errors
    ///
    /// `InvalidArgument` for an address that is not a store's; `PreconditionFailed` for a store of
    /// another protocol or an unusable credential store; `Unauthenticated` when signing in is
    /// refused, answers another request, or times out; `Unavailable` when the store cannot be
    /// reached.
    pub fn store_login(
        &mut self,
        request: StoreLoginRequest,
        progress: &mut dyn FnMut(Progress<'_>),
    ) -> Result<Outcome<LoginReceipt>, Error> {
        let origin = Origin::parse(&request.url)?;
        let http = Http::new(origin.clone(), None, &self.settings.child_env)?;
        let discovery = discover(&http)?;
        let vault = Vault::new(self.settings.secrets.as_ref());
        vault.probe()?;
        let opener = Opener::find(&self.settings.child_env);
        let receipt = |status, account| LoginReceipt {
            status,
            store: origin.to_string(),
            name: discovery.name.clone(),
            account,
            default: true,
            config: Connections::path(&self.settings.config_home),
            credential_store: vault.name(),
            browser: opener.as_ref().map(|opener| opener.program.clone()),
        };
        if request.mode.is_dry_run() {
            return Ok(Outcome::new(receipt(ReceiptStatus::DryRun, None)));
        }
        let loopback = Loopback::bind()?;
        let redirect_uri = loopback.redirect_uri()?;
        let pkce = Pkce::new()?;
        let state = oauth::random_token()?;
        let url =
            oauth::authorization_url(&discovery.oauth, &redirect_uri, &state, &pkce.challenge);
        progress(Progress::Store(StoreStep::SignIn { url: &url }));
        let mut warnings = Vec::new();
        match &opener {
            Some(opener) => {
                if let Err(problem) = opener.open(&url, &self.settings.child_env) {
                    warnings.push(format!(
                        "the browser did not open ({problem}); open the address above"
                    ));
                }
            }
            None => warnings.push("no browser opener was found; open the address above".into()),
        }
        for warning in &warnings {
            progress(Progress::Warning(warning));
        }
        let callback: Callback = loopback.wait(SIGN_IN_TIMEOUT, origin.as_str())?;
        let code = callback.code(&state, &discovery.oauth.issuer, origin.as_str())?;
        let tokens = oauth::exchange(&http, &discovery.oauth, &code, &pkce.verifier, &redirect_uri)
            .map_err(|error| from_api(&origin, error))?;
        let signed_in =
            Http::new(origin.clone(), Some(tokens.access_token.clone()), &self.settings.child_env)?;
        let me = Api::new(&signed_in).get_me().map_err(|error| from_api(&origin, error))?;
        vault.write(origin.as_str(), &tokens)?;
        let mut connections = Connections::load(&self.settings.config_home)?;
        connections.connect(StoreConnection {
            origin: origin.to_string(),
            name: discovery.name.clone(),
            email: me.email.clone(),
            role: me.role.clone(),
        });
        connections.save(&self.settings.config_home)?;
        let account = StoreAccount { email: me.email, name: me.name, role: me.role };
        Ok(Outcome { result: receipt(ReceiptStatus::Completed, Some(account)), warnings })
    }

    /// Revokes a store login at the store, then deletes its tokens and connection whatever the
    /// store answered. A dry run reads the saved login and changes nothing.
    ///
    /// # Errors
    ///
    /// `NotFound` when pkg has no login for the store; `PreconditionFailed` without a chosen store
    /// or with an unusable credential store.
    pub fn store_logout(
        &mut self,
        request: StoreLogoutRequest,
        progress: &mut dyn FnMut(Progress<'_>),
    ) -> Result<Outcome<LogoutReceipt>, Error> {
        let origin = session::choose(&self.settings, request.store.as_deref())?;
        let vault = Vault::new(self.settings.secrets.as_ref());
        let mut connections = Connections::load(&self.settings.config_home)?;
        let tokens = vault.read(origin.as_str())?;
        let saved = connections.get(origin.as_str()).is_some();
        if tokens.is_none() && !saved {
            return Err(Error::not_found(format!("pkg is not logged in to {origin}"))
                .with_details(ErrorDetails {
                    store: Some(origin.to_string()),
                    ..Default::default()
                }));
        }
        let config = Connections::path(&self.settings.config_home);
        if request.mode.is_dry_run() {
            return Ok(Outcome::new(LogoutReceipt {
                status: ReceiptStatus::DryRun,
                store: origin.to_string(),
                revocation: "not-attempted".into(),
                revocation_problem: None,
                secret_deleted: tokens.is_some(),
                connection_removed: saved,
                config,
            }));
        }
        let problem = match &tokens {
            Some(tokens) => revoke(&self.settings.child_env, &origin, tokens).err(),
            None => None,
        };
        let secret_deleted = vault.delete(origin.as_str())?;
        let connection_removed = connections.forget(origin.as_str());
        if connection_removed {
            connections.save(&self.settings.config_home)?;
        }
        let revocation = match (&tokens, &problem) {
            (None, _) => "not-attempted",
            (Some(_), None) => "revoked",
            (Some(_), Some(_)) => "unconfirmed",
        };
        let warnings: Vec<String> = problem
            .iter()
            .map(|problem| {
                format!("{origin} did not confirm it revoked pkg's login ({problem}); it is deleted here")
            })
            .collect();
        Ok(Outcome::with_warnings(
            LogoutReceipt {
                status: ReceiptStatus::Completed,
                store: origin.to_string(),
                revocation: revocation.into(),
                revocation_problem: problem,
                secret_deleted,
                connection_removed,
                config,
            },
            warnings,
            progress,
        ))
    }
}

/// Asks the store to revoke the refresh token, or the access token without one.
fn revoke(
    environment: &std::collections::BTreeMap<std::ffi::OsString, std::ffi::OsString>,
    origin: &Origin,
    tokens: &crate::store::secrets::Tokens,
) -> Result<(), String> {
    let http = Http::new(origin.clone(), None, environment).map_err(|error| error.message)?;
    let discovery = discover(&http).map_err(|error| error.message)?;
    let (token, hint) = match &tokens.refresh_token {
        Some(refresh) => (refresh.as_str(), "refresh_token"),
        None => (tokens.access_token.as_str(), "access_token"),
    };
    oauth::revoke(&http, &discovery.oauth, token, hint)
        .map_err(|error| from_api(origin, error).message)
}
