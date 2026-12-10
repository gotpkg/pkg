//! Members' enrolled devices: their registration with Apple and the builds that do not cover them.

use schemars::JsonSchema;
use serde::Serialize;

use crate::server::api;
use crate::server::catalog::check_limit;
use crate::server::session::Session;
use crate::{Client, Error, Outcome, Progress};

#[derive(Debug)]
pub struct ServerDevicesRequest {
    pub server: Option<String>,
    /// Only enabled devices that some current build does not cover yet.
    pub pending: bool,
    /// 1 to 100.
    pub limit: u64,
    pub cursor: Option<String>,
}

/// One page of every member's enrolled devices, newest first.
#[derive(Clone, Debug, Serialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ServerDevices {
    pub server: String,
    /// Whether the page holds only devices that some current build misses.
    pub pending: bool,
    pub items: Vec<ServerDevice>,
    pub has_more: bool,
    /// Pass as `--cursor` for the next page; null on the last one.
    pub next_cursor: Option<String>,
}

#[derive(Clone, Debug, Serialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ServerDevice {
    /// The server's stable device ID.
    pub id: String,
    /// The device's unique identifier, as provisioning profiles list it.
    pub udid: String,
    /// The member's name for the device.
    pub label: String,
    /// The hardware model the device reported, such as `iPhone17,1`; null when unknown.
    pub model: Option<String>,
    pub member: DeviceMember,
    pub registration: DeviceRegistration,
    /// The device compared with pkg's current build: `ready`, `waiting-for-build`, `registering`,
    /// `processing`, or `action-needed`; other values may appear.
    pub pkg_status: String,
    /// The apps its member may download whose current build does not cover it yet; empty for a
    /// device that is not enabled.
    pub missing_apps: Vec<MissingApp>,
    /// RFC 3339.
    pub enrolled_at: String,
}

/// The member a device belongs to.
#[derive(Clone, Debug, Serialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct DeviceMember {
    pub email: String,
    pub name: String,
}

/// A device's registration with the operator's Apple developer team.
#[derive(Clone, Debug, Serialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct DeviceRegistration {
    /// `manual`, `pending`, `processing`, `enabled`, or `failed`; other values may appear.
    pub state: String,
    /// Apple's explanation of a failure, or of the last transient error while pending.
    pub detail: Option<String>,
}

/// An app whose current build does not cover a device.
#[derive(Clone, Debug, Serialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct MissingApp {
    pub app_id: String,
    pub name: String,
    pub bundle_id: String,
    pub version: String,
    pub build: String,
}

impl Client {
    /// Reads one page of every member's enrolled devices, or with `pending` only enabled devices
    /// that a current build misses. Administrators only.
    ///
    /// # Errors
    ///
    /// `PermissionDenied` for a member who is not an administrator; otherwise as
    /// [`Client::server_apps`].
    pub fn server_devices(
        &mut self,
        request: ServerDevicesRequest,
        _progress: &mut dyn FnMut(Progress<'_>),
    ) -> Result<Outcome<ServerDevices>, Error> {
        check_limit(request.limit)?;
        let session = Session::open(&self.settings, request.server.as_deref())?;
        let page = session
            .api()
            .list_devices(
                Some(request.limit),
                request.cursor.as_deref(),
                request.pending.then_some(true),
            )
            .map_err(|error| session.error(error))?;
        Ok(Outcome::new(ServerDevices {
            server: session.origin().to_string(),
            pending: request.pending,
            has_more: page.next_cursor.is_some(),
            next_cursor: page.next_cursor,
            items: page.items.into_iter().map(ServerDevice::from).collect(),
        }))
    }
}

impl From<api::Device> for ServerDevice {
    fn from(device: api::Device) -> ServerDevice {
        ServerDevice {
            id: device.id,
            udid: device.udid,
            label: device.label,
            model: device.model,
            member: DeviceMember::from(device.member),
            registration: DeviceRegistration {
                state: device.registration.state,
                detail: device.registration.detail,
            },
            pkg_status: device.pkg_status,
            // Only administrators list devices, and the server gives them the apps.
            missing_apps: device
                .missing_apps
                .unwrap_or_default()
                .into_iter()
                .map(|app| MissingApp {
                    app_id: app.app_id,
                    name: app.name,
                    bundle_id: app.bundle_id,
                    version: app.version,
                    build: app.build,
                })
                .collect(),
            enrolled_at: device.enrolled_at,
        }
    }
}

impl From<api::MemberReference> for DeviceMember {
    fn from(member: api::MemberReference) -> DeviceMember {
        DeviceMember { email: member.email, name: member.name }
    }
}
