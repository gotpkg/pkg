//! The store connection `context` reports: local, and without credentials.

use std::path::PathBuf;

use schemars::JsonSchema;
use serde::Serialize;

use crate::store::connections::{Connections, StoreConnection};
use crate::store::origin::Origin;
use crate::{Error, Settings};

/// Which store commands use and how pkg would authenticate to it, read from local state only.
#[derive(Clone, Debug, Serialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct StoreContext {
    /// The store commands use when none is named; null when none is chosen.
    pub selected: Option<String>,
    /// Where that choice comes from: `environment` (the store URL setting) or `login` (the default
    /// `store login` saved); null when none is chosen.
    pub selected_by: Option<String>,
    /// The stores this machine has logged in to.
    pub connections: Vec<StoreConnection>,
    /// The file that keeps them, without credentials.
    pub config: PathBuf,
    /// Whether an automation credential is set; its value is never reported.
    pub token_set: bool,
    /// Where logins keep their tokens.
    pub credential_store: String,
}

/// Reads `store.json` and the settings; touches neither the network nor the credential store.
pub(crate) fn store_context(settings: &Settings) -> Result<StoreContext, Error> {
    let connections = Connections::load(&settings.config_home)?;
    let (selected, selected_by) = match (&settings.store_url, &connections.default) {
        // An address that is not one is shown as written; commands that use it say why.
        (Some(url), _) => (
            Some(Origin::parse(url).map_or_else(|_| url.clone(), |origin| origin.to_string())),
            Some("environment"),
        ),
        (None, Some(origin)) => (Some(origin.clone()), Some("login")),
        (None, None) => (None, None),
    };
    Ok(StoreContext {
        selected,
        selected_by: selected_by.map(str::to_string),
        connections: connections.connections,
        config: Connections::path(&settings.config_home),
        token_set: settings.store_token.is_some(),
        credential_store: settings.secrets.name(),
    })
}
