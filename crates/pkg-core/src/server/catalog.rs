//! The server's catalog: its apps and their releases, a page at a time.

use schemars::JsonSchema;
use serde::Serialize;

use crate::server::api;
use crate::server::session::Session;
use crate::{Client, Error, ErrorDetails, Outcome, Progress, Recovery};

/// The most items one page may hold.
pub const MAX_PAGE: u64 = 100;

#[derive(Debug)]
pub struct ServerAppsRequest {
    /// The server to read; `None` uses `Settings::server_url`, then the saved default.
    pub server: Option<String>,
    /// 1 to 100.
    pub limit: u64,
    /// The `next_cursor` of the previous page.
    pub cursor: Option<String>,
}

#[derive(Debug)]
pub struct ServerAppRequest {
    pub server: Option<String>,
    /// The server's app ID, or a bundle identifier exactly one app has.
    pub app: String,
    /// The page of releases: 1 to 100.
    pub limit: u64,
    pub cursor: Option<String>,
}

/// One page of the server's apps.
#[derive(Clone, Debug, Serialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ServerApps {
    /// The server's origin.
    pub server: String,
    pub items: Vec<ServerApp>,
    /// Whether more apps follow this page.
    pub has_more: bool,
    /// Pass as `--cursor` for the next page; null on the last one.
    pub next_cursor: Option<String>,
}

#[derive(Clone, Debug, Serialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ServerApp {
    /// The server's stable app ID.
    pub id: String,
    pub name: String,
    pub bundle_id: String,
    /// The Apple developer team that signs it.
    pub team_id: String,
    pub description: Option<String>,
    /// The build members are offered; null when none is selected.
    pub current: Option<ServerRelease>,
    /// The newest version and build ever published, withdrawn ones included.
    pub newest_release: Option<ReleaseNumbers>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, JsonSchema)]
pub struct ReleaseNumbers {
    pub version: String,
    pub build: String,
}

/// One app and a page of its releases, newest first.
#[derive(Clone, Debug, Serialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ServerAppDetails {
    pub server: String,
    pub app: ServerApp,
    pub releases: ServerReleases,
}

#[derive(Clone, Debug, Serialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ServerReleases {
    pub items: Vec<ServerRelease>,
    pub has_more: bool,
    /// Pass as `--cursor` for the next page; null on the last one.
    pub next_cursor: Option<String>,
}

/// One immutable build of an app.
#[derive(Clone, Debug, Serialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ServerRelease {
    pub artifact_id: String,
    pub version: String,
    pub build: String,
    /// Whether this is the app's current build.
    pub current: bool,
    /// `available`, `withdrawn`, or `expired`; other values may appear.
    pub state: String,
    /// `development` or `ad-hoc`; other values may appear.
    pub signing_mode: String,
    #[serde(rename = "minimumOS")]
    pub minimum_os: String,
    /// Device families: `iphone`, `ipad`.
    pub supported_devices: Vec<String>,
    /// The IPA's size in bytes.
    pub size: u64,
    pub sha256: String,
    /// RFC 3339.
    pub published_at: String,
    /// When its provisioning profile expires, RFC 3339.
    pub profile_expires_at: String,
    pub withdrawn_at: Option<String>,
    pub notes: String,
    pub compatibility: Compatibility,
    /// How its compatibility entitlements differ from the build it replaced as current.
    pub compatibility_changes: Vec<CompatibilityChange>,
    /// The device identifiers its profile covers; only administrators see them, null otherwise.
    pub provisioned_devices: Option<Vec<String>>,
}

/// The entitlements whose change between builds can cut an installed copy off from its data.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct Compatibility {
    pub icloud_containers: Vec<String>,
    /// `Development` or `Production`; null when the app does not use iCloud.
    pub icloud_environment: Option<String>,
    /// The push environment: `development` or `production`.
    pub aps_environment: Option<String>,
    pub app_groups: Vec<String>,
    pub keychain_access_groups: Vec<String>,
    pub associated_domains: Vec<String>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, JsonSchema)]
pub struct CompatibilityChange {
    /// `icloud-containers`, `icloud-environment`, `aps-environment`, `app-groups`,
    /// `keychain-access-groups`, or `associated-domains`; other values may appear.
    pub kind: String,
    pub previous: Vec<String>,
    pub current: Vec<String>,
}

impl Client {
    /// Reads one page of the server's apps.
    ///
    /// # Errors
    ///
    /// `InvalidArgument` for a limit outside 1 to 100 or a server address that is not one;
    /// `PreconditionFailed` without a chosen server; `Unauthenticated` without a usable login;
    /// `Unavailable` when the server cannot be reached.
    pub fn server_apps(
        &mut self,
        request: ServerAppsRequest,
        _progress: &mut dyn FnMut(Progress<'_>),
    ) -> Result<Outcome<ServerApps>, Error> {
        check_limit(request.limit)?;
        let session = Session::open(&self.settings, request.server.as_deref())?;
        let page = session
            .api()
            .list_apps(Some(request.limit), request.cursor.as_deref())
            .map_err(|error| session.error(error))?;
        Ok(Outcome::new(ServerApps {
            server: session.origin().to_string(),
            has_more: page.next_cursor.is_some(),
            next_cursor: page.next_cursor,
            items: page.items.into_iter().map(ServerApp::from).collect(),
        }))
    }

    /// Reads one app, by app ID or bundle identifier, and one page of its releases.
    ///
    /// # Errors
    ///
    /// `NotFound` for an app the server does not have; `InvalidArgument` for a bundle identifier
    /// several apps share, listing their IDs; otherwise as [`Client::server_apps`].
    pub fn server_app(
        &mut self,
        request: ServerAppRequest,
        _progress: &mut dyn FnMut(Progress<'_>),
    ) -> Result<Outcome<ServerAppDetails>, Error> {
        check_limit(request.limit)?;
        let session = Session::open(&self.settings, request.server.as_deref())?;
        let app = find_app(&session, &request.app)?;
        let releases = session
            .api()
            .list_releases(&app.id, Some(request.limit), request.cursor.as_deref())
            .map_err(|error| session.error(error))?;
        Ok(Outcome::new(ServerAppDetails {
            server: session.origin().to_string(),
            app: ServerApp::from(app),
            releases: ServerReleases {
                has_more: releases.next_cursor.is_some(),
                next_cursor: releases.next_cursor,
                items: releases.items.into_iter().map(ServerRelease::from).collect(),
            },
        }))
    }
}

pub(crate) fn check_limit(limit: u64) -> Result<(), Error> {
    if (1..=MAX_PAGE).contains(&limit) {
        Ok(())
    } else {
        Err(Error::invalid_argument(format!("a page holds 1 to {MAX_PAGE} items, not {limit}"))
            .with_details(ErrorDetails {
                argument: Some("limit".into()),
                value: Some(limit.to_string()),
                ..Default::default()
            }))
    }
}

/// The app `name` means: an app ID, or the bundle identifier of exactly one app.
pub(crate) fn find_app(session: &Session, name: &str) -> Result<api::App, Error> {
    let api = session.api();
    match api.get_app(name) {
        Ok(app) => return Ok(app),
        Err(error) if error.problem().is_some_and(|problem| problem.status == 404) => {}
        Err(error) => return Err(session.error(error)),
    }
    let mut matches = Vec::new();
    let mut cursor: Option<String> = None;
    loop {
        let page = api
            .list_apps(Some(MAX_PAGE), cursor.as_deref())
            .map_err(|error| session.error(error))?;
        matches.extend(page.items.into_iter().filter(|app| app.bundle_id == name));
        match page.next_cursor {
            Some(next) => cursor = Some(next),
            None => break,
        }
    }
    let details = |apps: Vec<String>| ErrorDetails {
        server: Some(session.origin().to_string()),
        value: Some(name.to_string()),
        apps: Some(apps),
        ..Default::default()
    };
    match matches.len() {
        1 => Ok(matches.remove(0)),
        0 => Err(Error::not_found(format!("{} has no app {name}", session.origin()))
            .with_details(details(Vec::new()))
            .recover(Recovery::ServerApps)),
        _ => {
            let ids: Vec<String> = matches.iter().map(|app| app.id.clone()).collect();
            Err(Error::invalid_argument(format!(
                "apps of {} teams use the bundle identifier {name}; name one by its app ID",
                matches.len()
            ))
            .with_details(details(ids)))
        }
    }
}

impl From<api::App> for ServerApp {
    fn from(app: api::App) -> ServerApp {
        ServerApp {
            id: app.id,
            name: app.name,
            bundle_id: app.bundle_id,
            team_id: app.team_id,
            description: app.description,
            current: app.current.map(ServerRelease::from),
            newest_release: app
                .newest_release
                .map(|newest| ReleaseNumbers { version: newest.version, build: newest.build }),
        }
    }
}

impl From<api::Artifact> for ServerRelease {
    fn from(artifact: api::Artifact) -> ServerRelease {
        ServerRelease {
            artifact_id: artifact.id,
            version: artifact.version,
            build: artifact.build,
            current: artifact.current,
            state: artifact.state,
            signing_mode: artifact.signing_mode,
            minimum_os: artifact.minimum_os,
            supported_devices: artifact.supported_devices,
            size: artifact.size,
            sha256: artifact.sha256,
            published_at: artifact.published_at,
            profile_expires_at: artifact.profile_expires_at,
            withdrawn_at: artifact.withdrawn_at,
            notes: artifact.notes,
            compatibility: Compatibility::from(artifact.compatibility),
            compatibility_changes: artifact
                .compatibility_changes
                .into_iter()
                .map(CompatibilityChange::from)
                .collect(),
            provisioned_devices: artifact.provisioned_devices,
        }
    }
}

impl From<api::Compatibility> for Compatibility {
    fn from(compatibility: api::Compatibility) -> Compatibility {
        Compatibility {
            icloud_containers: compatibility.icloud_containers,
            icloud_environment: compatibility.icloud_environment,
            aps_environment: compatibility.aps_environment,
            app_groups: compatibility.app_groups,
            keychain_access_groups: compatibility.keychain_access_groups,
            associated_domains: compatibility.associated_domains,
        }
    }
}

impl From<Compatibility> for api::Compatibility {
    fn from(compatibility: Compatibility) -> api::Compatibility {
        api::Compatibility {
            icloud_containers: compatibility.icloud_containers,
            icloud_environment: compatibility.icloud_environment,
            aps_environment: compatibility.aps_environment,
            app_groups: compatibility.app_groups,
            keychain_access_groups: compatibility.keychain_access_groups,
            associated_domains: compatibility.associated_domains,
        }
    }
}

impl From<api::CompatibilityChange> for CompatibilityChange {
    fn from(change: api::CompatibilityChange) -> CompatibilityChange {
        CompatibilityChange {
            kind: change.kind,
            previous: change.previous,
            current: change.current,
        }
    }
}
