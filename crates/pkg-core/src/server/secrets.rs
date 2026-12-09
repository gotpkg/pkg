//! Where server logins keep their tokens: the platform's credential store, never a plain file.

use std::sync::Arc;

use keyring_core::{CredentialStore, Entry};
use serde::{Deserialize, Serialize};

use crate::{Error, ErrorDetails, Recovery};

/// A store of one secret per server origin. Hosts may supply their own, such as an in-memory one
/// in tests; pkg uses [`PlatformSecrets`].
pub trait SecretStore: Send + Sync {
    /// The store as a person would name it, such as "the macOS Keychain".
    fn name(&self) -> String;

    /// The secret saved for `origin`, if any.
    ///
    /// # Errors
    ///
    /// Why the store could not be read, in a sentence.
    fn read(&self, origin: &str) -> Result<Option<String>, String>;

    /// Saves `secret` for `origin`, replacing any earlier one.
    ///
    /// # Errors
    ///
    /// Why the store could not be written, in a sentence.
    fn write(&self, origin: &str, secret: &str) -> Result<(), String>;

    /// Deletes the secret for `origin`, returning whether there was one.
    ///
    /// # Errors
    ///
    /// Why the store could not be changed, in a sentence.
    fn delete(&self, origin: &str) -> Result<bool, String>;
}

/// The service name server tokens are saved under, with the server's origin as the account.
pub const SECRET_SERVICE: &str = "dev.gotpkg.pkg.server";

/// The macOS Keychain, the Windows Credential Manager, or the Secret Service on Linux.
#[derive(Clone, Copy, Debug)]
pub struct PlatformSecrets;

impl PlatformSecrets {
    fn entry(origin: &str) -> Result<Entry, String> {
        let store = platform_store().map_err(|error| error.to_string())?;
        store.build(SECRET_SERVICE, origin, None).map_err(|error| error.to_string())
    }
}

#[cfg(target_os = "macos")]
fn platform_store() -> keyring_core::Result<Arc<CredentialStore>> {
    apple_native_keyring_store::keychain::Store::new().map(|store| store as Arc<CredentialStore>)
}

#[cfg(windows)]
fn platform_store() -> keyring_core::Result<Arc<CredentialStore>> {
    windows_native_keyring_store::Store::new().map(|store| store as Arc<CredentialStore>)
}

#[cfg(target_os = "linux")]
fn platform_store() -> keyring_core::Result<Arc<CredentialStore>> {
    zbus_secret_service_keyring_store::Store::new().map(|store| store as Arc<CredentialStore>)
}

#[cfg(not(any(target_os = "macos", windows, target_os = "linux")))]
fn platform_store() -> keyring_core::Result<Arc<CredentialStore>> {
    Err(keyring_core::Error::NotSupportedByStore("this operating system".into()))
}

impl SecretStore for PlatformSecrets {
    fn name(&self) -> String {
        if cfg!(target_os = "macos") {
            "the macOS Keychain".into()
        } else if cfg!(windows) {
            "the Windows Credential Manager".into()
        } else {
            "the Secret Service".into()
        }
    }

    fn read(&self, origin: &str) -> Result<Option<String>, String> {
        match Self::entry(origin)?.get_password() {
            Ok(secret) => Ok(Some(secret)),
            Err(keyring_core::Error::NoEntry) => Ok(None),
            Err(error) => Err(error.to_string()),
        }
    }

    fn write(&self, origin: &str, secret: &str) -> Result<(), String> {
        Self::entry(origin)?.set_password(secret).map_err(|error| error.to_string())
    }

    fn delete(&self, origin: &str) -> Result<bool, String> {
        match Self::entry(origin)?.delete_credential() {
            Ok(()) => Ok(true),
            Err(keyring_core::Error::NoEntry) => Ok(false),
            Err(error) => Err(error.to_string()),
        }
    }
}

/// What a login saves for one server: OAuth tokens for the `pkg-cli` client.
#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Tokens {
    pub access_token: String,
    pub refresh_token: Option<String>,
    /// When the access token expires, in seconds since the Unix epoch.
    pub expires_at: u64,
}

impl std::fmt::Debug for Tokens {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter
            .debug_struct("Tokens")
            .field("expires_at", &self.expires_at)
            .finish_non_exhaustive()
    }
}

/// An account no real server uses, read to learn whether the credential store works at all.
const PROBE: &str = "pkg-availability-probe";

/// Reads, writes, and deletes [`Tokens`] in a [`SecretStore`], turning its failures into the
/// one error a person can act on.
pub(crate) struct Vault<'a> {
    store: &'a dyn SecretStore,
}

impl<'a> Vault<'a> {
    pub(crate) fn new(store: &'a dyn SecretStore) -> Vault<'a> {
        Vault { store }
    }

    pub(crate) fn name(&self) -> String {
        self.store.name()
    }

    /// Checks that the credential store can be used, without touching a real login.
    pub(crate) fn probe(&self) -> Result<(), Error> {
        self.store.read(PROBE).map(|_| ()).map_err(|problem| self.unavailable(&problem))
    }

    pub(crate) fn read(&self, origin: &str) -> Result<Option<Tokens>, Error> {
        let Some(secret) = self.store.read(origin).map_err(|problem| self.unavailable(&problem))?
        else {
            return Ok(None);
        };
        serde_json::from_str(&secret).map(Some).map_err(|_| {
            Error::precondition(format!(
                "the login saved for {origin} in {} is not one pkg wrote",
                self.store.name()
            ))
            .with_details(ErrorDetails { server: Some(origin.to_string()), ..Default::default() })
            .recover(Recovery::ServerLogin(origin.to_string()))
        })
    }

    pub(crate) fn write(&self, origin: &str, tokens: &Tokens) -> Result<(), Error> {
        let secret = serde_json::to_string(tokens)
            .map_err(|error| Error::internal(format!("cannot encode the login: {error}")))?;
        self.store.write(origin, &secret).map_err(|problem| self.unavailable(&problem))
    }

    pub(crate) fn delete(&self, origin: &str) -> Result<bool, Error> {
        self.store.delete(origin).map_err(|problem| self.unavailable(&problem))
    }

    fn unavailable(&self, problem: &str) -> Error {
        Error::precondition(format!(
            "pkg cannot use {} to keep server logins: {problem}",
            self.store.name()
        ))
        .recover(Recovery::ServerToken)
    }
}
