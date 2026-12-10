//! Which groups may download an app.

use schemars::JsonSchema;
use serde::Serialize;

use crate::server::api::AppGroupsPut;
use crate::server::catalog::find_app;
use crate::server::groups::{self, GroupReference};
use crate::server::session::Session;
use crate::{Client, Error, ErrorDetails, ErrorKind, Mode, Outcome, Progress, ReceiptStatus};

#[derive(Debug)]
pub struct AppAccessRequest {
    pub server: Option<String>,
    /// The server's app ID, or a bundle identifier exactly one app has.
    pub app: String,
    pub change: AccessChange,
    pub mode: Mode,
}

/// What to do with an app's groups.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum AccessChange {
    /// Change nothing; report the groups.
    Show,
    /// Replace them with these groups, by ID or name; at least one.
    Groups(Vec<String>),
    /// Leave the app to administrators only.
    AdministratorsOnly,
}

/// Which groups may download an app, and what changing them did or would do.
#[derive(Clone, Debug, Serialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct AppAccess {
    pub status: ReceiptStatus,
    pub server: String,
    pub app: AccessApp,
    /// `shown` (nothing was asked to change), `changed`, or `unchanged` (the app already had
    /// exactly those groups).
    pub outcome: String,
    /// The groups that may download the app afterwards, All members first; administrators always
    /// can.
    pub groups: Vec<GroupReference>,
    /// Whether only administrators can see and download the app: it has no group.
    pub administrator_only: bool,
    /// The groups before the change; null when nothing was asked to change.
    pub previous_groups: Option<Vec<GroupReference>>,
}

#[derive(Clone, Debug, Serialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct AccessApp {
    /// The server's app ID.
    pub id: String,
    pub name: String,
    pub bundle_id: String,
}

impl Client {
    /// Reports which groups may download an app, or replaces them. Administrators only. A dry
    /// run reads the app and the groups and changes nothing; it cannot tell which app is the
    /// server's pkg app, which must keep All members.
    ///
    /// # Errors
    ///
    /// `InvalidArgument` for an empty list of groups, All members named together with a custom
    /// group, or a bundle identifier several apps share; `NotFound` for an app or group the server
    /// does not have; `PermissionDenied` for anyone but an administrator; `Conflict` when the
    /// change would take All members off the server's pkg app; otherwise as
    /// [`Client::server_apps`].
    pub fn server_app_access(
        &mut self,
        request: AppAccessRequest,
        _progress: &mut dyn FnMut(Progress<'_>),
    ) -> Result<Outcome<AppAccess>, Error> {
        if request.change == AccessChange::Groups(Vec::new()) {
            return Err(Error::invalid_argument("name at least one group").with_details(
                ErrorDetails { argument: Some("group".into()), ..Default::default() },
            ));
        }
        let session = Session::open(&self.settings, request.server.as_deref())?;
        let app = find_app(&session, &request.app)?;
        let Some(current) = app.groups.clone() else {
            return Err(Error::new(
                ErrorKind::PermissionDenied,
                format!(
                    "{}: only administrators see which groups may download {}",
                    session.origin(),
                    app.name
                ),
            )
            .with_details(ErrorDetails {
                server: Some(session.origin().to_string()),
                reason: Some("auth.forbidden".into()),
                ..Default::default()
            }));
        };
        let current: Vec<GroupReference> = current.into_iter().map(GroupReference::from).collect();
        let wanted = match &request.change {
            AccessChange::Show => None,
            AccessChange::AdministratorsOnly => Some(Vec::new()),
            AccessChange::Groups(names) => {
                let all = groups::all_groups(&session)?;
                let found = groups::find_all(&session, &all, names)?;
                groups::refuse_combined(&session, &found)?;
                Some(found)
            }
        };
        let status = if request.mode.is_dry_run() {
            ReceiptStatus::DryRun
        } else {
            ReceiptStatus::Completed
        };
        let access = |outcome: &str,
                      groups: Vec<GroupReference>,
                      previous: Option<Vec<GroupReference>>| AppAccess {
            status,
            server: session.origin().to_string(),
            app: AccessApp {
                id: app.id.clone(),
                name: app.name.clone(),
                bundle_id: app.bundle_id.clone(),
            },
            outcome: outcome.into(),
            administrator_only: groups.is_empty(),
            groups,
            previous_groups: previous,
        };
        let Some(wanted) = wanted else {
            return Ok(Outcome::new(access("shown", current, None)));
        };
        let unchanged = wanted.len() == current.len()
            && wanted.iter().all(|group| current.iter().any(|other| other.id == group.id));
        if unchanged {
            return Ok(Outcome::new(access("unchanged", current.clone(), Some(current))));
        }
        if request.mode.is_dry_run() {
            let mut groups = wanted;
            groups::sort(&mut groups);
            return Ok(Outcome::new(access("changed", groups, Some(current))));
        }
        let body =
            AppGroupsPut { group_ids: wanted.iter().map(|group| group.id.clone()).collect() };
        let changed = session.api().set_app_groups(&app.id, &body).map_err(|error| {
            let error = groups::explain_combined(&session, session.error(error));
            if error.details.reason.as_deref() == Some("app.all-members-required") {
                Error {
                    message: format!(
                        "{} is the server's pkg app, which must keep All members: members install \
                         every other app through it",
                        app.name
                    ),
                    ..error
                }
            } else {
                error
            }
        })?;
        let groups = match changed.groups {
            Some(groups) => groups.into_iter().map(GroupReference::from).collect(),
            None => {
                let mut groups = wanted;
                groups::sort(&mut groups);
                groups
            }
        };
        Ok(Outcome::new(access("changed", groups, Some(current))))
    }
}
