//! The server connection `context` reports: local, and without credentials.

use std::path::PathBuf;

use schemars::JsonSchema;
use serde::Serialize;

use crate::server::connections::{Connections, ServerConnection};
use crate::server::origin::Origin;
use crate::{Error, Settings};

/// Which server commands use and how pkg would authenticate to it, read from local state only.
#[derive(Clone, Debug, Serialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ServerContext {
    /// The server commands use when none is named; null when none is chosen.
    pub selected: Option<String>,
    /// Where that choice comes from: `environment` (the server URL setting) or `login` (the default
    /// `server login` saved); null when none is chosen.
    pub selected_by: Option<String>,
    /// The servers this machine has logged in to.
    pub connections: Vec<ServerConnection>,
    /// The file that keeps them, without credentials.
    pub config: PathBuf,
    /// Whether an automation credential is set; its value is never reported.
    pub token_set: bool,
    /// Where logins keep their tokens.
    pub credential_store: String,
}

/// Reads `servers.json` and the settings; touches neither the network nor the credential store.
pub(crate) fn server_context(settings: &Settings) -> Result<ServerContext, Error> {
    let connections = Connections::load(&settings.config_home)?;
    let (selected, selected_by) = match (&settings.server_url, &connections.default) {
        // An address that is not one is shown as written; commands that use it say why.
        (Some(url), _) => (
            Some(Origin::parse(url).map_or_else(|_| url.clone(), |origin| origin.to_string())),
            Some("environment"),
        ),
        (None, Some(origin)) => (Some(origin.clone()), Some("login")),
        (None, None) => (None, None),
    };
    Ok(ServerContext {
        selected,
        selected_by: selected_by.map(str::to_string),
        connections: connections.connections,
        config: Connections::path(&settings.config_home),
        token_set: settings.server_token.is_some(),
        credential_store: settings.secrets.name(),
    })
}
