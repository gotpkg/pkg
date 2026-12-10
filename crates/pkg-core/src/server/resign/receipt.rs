//! What re-signing is asked to do, and what it did.

use schemars::JsonSchema;
use serde::Serialize;

use crate::server::api;
use crate::server::devices::DeviceMember;
use crate::{Mode, ReceiptStatus};

#[derive(Debug)]
pub struct ResignRequest {
    pub server: Option<String>,
    /// Only this app, by app ID or bundle identifier, re-signed even when no device is missing
    /// from its current build; `None` for every app the server lists as pending.
    pub app: Option<String>,
    /// The signing identity as `codesign --sign` takes it: a SHA-1 hash or a name. `None` uses the
    /// Keychain identity whose certificate signed each build.
    pub identity: Option<String>,
    pub mode: Mode,
}

/// What started a run.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, JsonSchema)]
#[serde(rename_all = "kebab-case")]
pub enum ResignTrigger {
    /// The command itself, run once.
    Command,
    /// A watch starting.
    Startup,
    /// A verified webhook delivery.
    Webhook,
    /// A watch's poll interval.
    Poll,
}

/// What one run re-signed, or would.
#[derive(Clone, Debug, Serialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ResignReceipt {
    pub status: ReceiptStatus,
    pub server: String,
    pub trigger: ResignTrigger,
    /// The identity the request named; null when each build is signed with the Keychain identity
    /// whose certificate signed it.
    pub identity: Option<String>,
    /// Each app, in the order it was handled; empty when every current build covers every enabled
    /// device.
    pub apps: Vec<ResignedApp>,
}

#[derive(Clone, Debug, Serialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ResignedApp {
    pub app: ResignApp,
    /// The current build, whose version and build stay the same.
    pub artifact: ResignArtifact,
    /// `reprovisioned` (the server replaced the build's IPA), `existing` (it already had this
    /// IPA), or `would-reprovision` in a dry run; other values may appear.
    pub outcome: String,
    pub identity: SigningIdentity,
    /// The bundle identifiers of the app extensions re-signed with the app.
    pub extensions: Vec<String>,
    /// The enabled devices the current build did not cover.
    pub missing_devices: Vec<MissingDevice>,
    /// The UDIDs the new profiles list that the replaced ones did not; null in a dry run.
    pub devices_added: Option<Vec<String>>,
    /// The re-signed IPA's SHA-256; null in a dry run.
    pub sha256: Option<String>,
    /// Members told by email that pkg now installs on one of their devices; null in a dry run.
    pub members_emailed: Option<u64>,
}

#[derive(Clone, Debug, Serialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ResignApp {
    pub id: String,
    pub name: String,
    pub bundle_id: String,
}

#[derive(Clone, Debug, Serialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ResignArtifact {
    pub id: String,
    pub version: String,
    pub build: String,
}

/// The identity a build is signed with.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct SigningIdentity {
    /// What `codesign --sign` is given: the SHA-1 hash of the identity's certificate.
    pub id: String,
    /// The Keychain's name for it, such as `Apple Development: Alex Doe (ABCDE12345)`.
    pub name: String,
}

/// An enabled device a current build does not cover.
#[derive(Clone, Debug, Serialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct MissingDevice {
    pub udid: String,
    pub label: String,
    pub member: DeviceMember,
}

impl From<api::ProvisioningDevice> for MissingDevice {
    fn from(device: api::ProvisioningDevice) -> MissingDevice {
        MissingDevice {
            udid: device.udid,
            label: device.label,
            member: DeviceMember::from(device.member),
        }
    }
}
