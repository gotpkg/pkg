//! `store.json` in pkg's configuration directory: the stores this machine has logged in to and
//! which one is the default. It never holds a credential.

use std::io::Write;
use std::path::{Path, PathBuf};

use schemars::JsonSchema;
use serde::{Deserialize, Serialize};

use crate::{Error, ErrorDetails, Recovery};

pub(crate) const CONNECTIONS_FILE: &str = "store.json";

/// One store this machine has logged in to.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct StoreConnection {
    /// The store's origin, such as `https://pkg.example.com`.
    pub origin: String,
    /// The store's display name.
    pub name: String,
    /// The account's email address.
    pub email: String,
    /// The account's role when it logged in: `member` or `administrator`.
    pub role: String,
}

#[derive(Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Connections {
    /// The origin commands use when none is named.
    #[serde(default)]
    pub default: Option<String>,
    #[serde(default)]
    pub connections: Vec<StoreConnection>,
}

impl Connections {
    pub(crate) fn path(config_home: &Path) -> PathBuf {
        config_home.join(CONNECTIONS_FILE)
    }

    /// The saved connections; none when the file does not exist.
    pub(crate) fn load(config_home: &Path) -> Result<Connections, Error> {
        let path = Connections::path(config_home);
        let text = match std::fs::read_to_string(&path) {
            Ok(text) => text,
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
                return Ok(Connections::default());
            }
            Err(error) => return Err(unusable(&path, &error.to_string())),
        };
        serde_json::from_str(&text).map_err(|error| unusable(&path, &error.to_string()))
    }

    /// Writes the file whole, through a temporary file beside it, so a crash leaves the old one.
    pub(crate) fn save(&self, config_home: &Path) -> Result<(), Error> {
        let path = Connections::path(config_home);
        let fail = |error: std::io::Error| {
            Error::precondition(format!("cannot write {}: {error}", path.display()))
                .with_details(ErrorDetails { path: Some(path.clone()), ..Default::default() })
        };
        std::fs::create_dir_all(config_home).map_err(fail)?;
        let text = serde_json::to_string_pretty(self).map_err(|error| {
            Error::internal(format!("cannot encode {CONNECTIONS_FILE}: {error}"))
        })?;
        let temporary = config_home.join(format!(".{CONNECTIONS_FILE}.{}", std::process::id()));
        let written = std::fs::File::create(&temporary)
            .and_then(|mut file| {
                file.write_all(format!("{text}\n").as_bytes()).and(file.sync_all())
            })
            .and_then(|()| std::fs::rename(&temporary, &path));
        if let Err(error) = written {
            let _ = std::fs::remove_file(&temporary);
            return Err(fail(error));
        }
        Ok(())
    }

    pub(crate) fn get(&self, origin: &str) -> Option<&StoreConnection> {
        self.connections.iter().find(|connection| connection.origin == origin)
    }

    /// Adds or replaces the connection for its origin and makes it the default.
    pub(crate) fn connect(&mut self, connection: StoreConnection) {
        self.connections.retain(|known| known.origin != connection.origin);
        self.default = Some(connection.origin.clone());
        self.connections.push(connection);
        self.connections.sort_by(|left, right| left.origin.cmp(&right.origin));
    }

    /// Forgets `origin`, and the default when it was that one. Whether it was saved.
    pub(crate) fn forget(&mut self, origin: &str) -> bool {
        let before = self.connections.len();
        self.connections.retain(|known| known.origin != origin);
        if self.default.as_deref() == Some(origin) {
            self.default = None;
        }
        self.connections.len() != before
    }
}

fn unusable(path: &Path, problem: &str) -> Error {
    Error::precondition(format!("cannot read {}: {problem}", path.display()))
        .with_details(ErrorDetails { path: Some(path.to_path_buf()), ..Default::default() })
        .recover(Recovery::MoveAside(path.to_path_buf()))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn connection(origin: &str) -> StoreConnection {
        StoreConnection {
            origin: origin.into(),
            name: "Store".into(),
            email: "mark@example.com".into(),
            role: "administrator".into(),
        }
    }

    #[test]
    fn the_newest_login_is_the_default_and_forgetting_it_leaves_none() {
        let mut connections = Connections::default();
        connections.connect(connection("https://b.example.com"));
        connections.connect(connection("https://a.example.com"));
        assert_eq!(connections.default.as_deref(), Some("https://a.example.com"));
        assert!(connections.forget("https://a.example.com"));
        assert_eq!(connections.default, None);
        assert!(connections.get("https://b.example.com").is_some());
        assert!(!connections.forget("https://a.example.com"));
    }

    #[test]
    fn the_file_round_trips_and_a_missing_one_is_empty() {
        let directory = tempfile::tempdir().unwrap();
        let home = directory.path().join("pkg");
        assert_eq!(Connections::load(&home).unwrap(), Connections::default());
        let mut connections = Connections::default();
        connections.connect(connection("https://pkg.example.com"));
        connections.save(&home).unwrap();
        assert_eq!(Connections::load(&home).unwrap(), connections);
        let text = std::fs::read_to_string(Connections::path(&home)).unwrap();
        assert!(!text.to_lowercase().contains("token"), "{text}");
    }

    #[test]
    fn a_damaged_file_is_reported_not_replaced() {
        let directory = tempfile::tempdir().unwrap();
        std::fs::write(directory.path().join(CONNECTIONS_FILE), "{").unwrap();
        let error = Connections::load(directory.path()).unwrap_err();
        assert_eq!(error.kind, crate::ErrorKind::PreconditionFailed);
    }
}
