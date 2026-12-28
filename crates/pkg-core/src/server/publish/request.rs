//! What `server_publish` is asked to do and the receipt it returns.

use std::path::PathBuf;

use schemars::JsonSchema;
use serde::Serialize;

use crate::server::catalog::{CompatibilityChange, ReleaseNumbers};
use crate::server::groups::GroupReference;
use crate::{Mode, ReceiptStatus};

#[derive(Debug)]
pub struct PublishRequest {
    /// The server to publish to; `None` uses `Settings::server_url`, then the saved default.
    pub server: Option<String>,
    pub source: PublishSource,
    /// Release notes; may be empty, but must explain a permitted compatibility change.
    pub notes: String,
    /// The app's current artifact publication may replace. `None` uses the one the server's first
    /// preflight reported, before anything was built.
    pub expect_current: Option<ExpectedCurrent>,
    /// Permit a change of the compatibility entitlements since the current build.
    pub allow_compatibility_changes: bool,
    /// The groups, by ID or name, that may download the app if the server does not have it yet,
    /// instead of All members. Empty keeps the default; an app the server has is refused.
    pub groups: Vec<String>,
    pub mode: Mode,
}

/// The current artifact a publication is conditional on.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum ExpectedCurrent {
    /// The app has no current artifact, or is new.
    Nothing,
    Artifact(String),
}

#[derive(Debug)]
pub enum PublishSource {
    /// An IPA that is already built and signed; it keeps its own version and build.
    Ipa(PathBuf),
    /// Build, sign, and export with Xcode.
    Xcode(XcodeInputs),
}

/// Inputs that override `pkg-server.toml` in `directory`, field by field.
#[derive(Clone, Debug, Default)]
pub struct XcodeInputs {
    /// Absolute: holds `pkg-server.toml`, relative paths start here, and `prepare` runs here.
    pub directory: PathBuf,
    pub workspace: Option<PathBuf>,
    pub project: Option<PathBuf>,
    pub scheme: Option<String>,
    pub configuration: Option<String>,
    pub team: Option<String>,
    pub export_method: Option<ExportMethod>,
    pub icloud_environment: Option<ICloudEnvironment>,
    /// An explicit build number; `None` chooses `max(now, newest + 1)`.
    pub build_number: Option<u64>,
    /// Let Xcode create or update provisioning profiles (`-allowProvisioningUpdates`).
    pub allow_provisioning_updates: bool,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, JsonSchema)]
#[serde(rename_all = "kebab-case")]
pub enum ExportMethod {
    /// Xcode's `debugging` export: development certificate and profile.
    #[default]
    Development,
    /// Xcode's `release-testing` export: distribution certificate and ad hoc profile.
    AdHoc,
}

impl ExportMethod {
    /// The method name Xcode 27's `-exportOptionsPlist` expects.
    pub(crate) fn xcode_name(self) -> &'static str {
        match self {
            ExportMethod::Development => "debugging",
            ExportMethod::AdHoc => "release-testing",
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, JsonSchema)]
pub enum ICloudEnvironment {
    Development,
    Production,
}

impl ICloudEnvironment {
    pub(crate) fn as_str(self) -> &'static str {
        match self {
            ICloudEnvironment::Development => "Development",
            ICloudEnvironment::Production => "Production",
        }
    }
}

/// What publishing did, or in a dry run would do.
#[derive(Clone, Debug, Serialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct PublishReceipt {
    pub status: ReceiptStatus,
    /// The server's origin.
    pub server: String,
    /// `xcode` or `ipa`.
    pub source: PublishSourceKind,
    /// The IPA published: the one given, or the one Xcode exported. Null in a dry run that would
    /// build.
    pub ipa: Option<PathBuf>,
    pub app: PublishedApp,
    pub release: PublishedRelease,
    /// How the build number was chosen: `automatic`, `explicit`, or `ipa` (the IPA's own).
    pub build_number: BuildNumberSource,
    /// The newest release the server had published for the app beforehand; null for a new app.
    pub newest_published: Option<ReleaseNumbers>,
    /// The IPA; null in a dry run that would build, since its digest and size are not known yet.
    pub artifact: Option<PublishedArtifact>,
    /// The app icon sent as the catalog artwork (in a dry run: that would be sent), sized to fit
    /// the server's limit. Null when the app has no icon pkg can read, no size of it fits, the
    /// server refused it or already has the IPA, or in a dry run that would build.
    pub artwork: Option<PublishedArtwork>,
    /// `published` (a new artifact) or `existing` (the server already had these bytes); null in
    /// a dry run.
    pub outcome: Option<String>,
    pub current: CurrentBuild,
    /// Null in a dry run.
    pub notifications: Option<Notifications>,
    /// Whether Apple's tools verified the signature and profile on this machine.
    pub apple_verification: AppleVerification,
    /// Whether Xcode was allowed to create or update provisioning profiles.
    pub provisioning_updates: bool,
    /// How the compatibility entitlements differ from the current build's; publishing them needs
    /// permission.
    pub compatibility_changes: Vec<CompatibilityChange>,
    /// The groups the new app was given (in a dry run: would be), when the request named any;
    /// null otherwise, when a new app gets All members and an existing one keeps its groups.
    pub groups: Option<Vec<GroupReference>>,
    /// The server's presence schemes pkg chose for `prepare` (in a dry run: would choose), when
    /// `pkg-server.toml` sets `presence-schemes-from-server = true`; null otherwise and for an IPA.
    pub presence_schemes: Option<PresenceSchemes>,
    /// What a dry run cannot know before building: `sha256`, `size`, `artwork`, `app`,
    /// `version`, `build`. Empty otherwise.
    pub unknown: Vec<String>,
}

/// The presence schemes a build of pkg declares as `LSApplicationQueriesSchemes`.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct PresenceSchemes {
    /// The schemes handed to `prepare` as `PKG_PRESENCE_SCHEMES`: the server's pkg app's own
    /// first, then the server's in the order given, without repeats, at most 25.
    pub included: Vec<String>,
    /// The schemes left out over the limit of 25, in the server's order.
    pub omitted: Vec<String>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, JsonSchema)]
#[serde(rename_all = "kebab-case")]
pub enum PublishSourceKind {
    Xcode,
    Ipa,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, JsonSchema)]
#[serde(rename_all = "kebab-case")]
pub enum BuildNumberSource {
    /// `max(now, newest published build + 1)`.
    Automatic,
    /// The request's build number.
    Explicit,
    /// The IPA's own `CFBundleVersion`.
    Ipa,
}

#[derive(Clone, Debug, Serialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct PublishedApp {
    /// The server's app ID; null for an app the server does not have yet in a dry run.
    pub id: Option<String>,
    /// The app's display name.
    pub name: Option<String>,
    pub team_id: Option<String>,
    pub bundle_id: Option<String>,
}

#[derive(Clone, Debug, Serialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct PublishedRelease {
    /// The marketing version (`CFBundleShortVersionString`).
    pub version: Option<String>,
    /// The build number (`CFBundleVersion`).
    pub build: Option<String>,
    pub notes: String,
}

#[derive(Clone, Debug, Serialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct PublishedArtifact {
    /// The server's artifact ID; null in a dry run of a new release.
    pub id: Option<String>,
    /// SHA-256 of the IPA, as 64 lowercase hexadecimal digits.
    pub sha256: String,
    /// The IPA's size in bytes.
    pub size: u64,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct PublishedArtwork {
    /// Its width in pixels.
    pub width: u32,
    /// Its height in pixels.
    pub height: u32,
    /// The PNG's size in bytes.
    pub size: u64,
}

#[derive(Clone, Debug, Serialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct CurrentBuild {
    /// The current artifact publication was conditional on; null for none.
    pub expected: Option<String>,
    /// Whether publication made this artifact the app's current build; null in a dry run.
    pub selected: Option<bool>,
    /// The app's current artifact afterwards; null in a dry run.
    pub artifact_id: Option<String>,
}

#[derive(Clone, Debug, Serialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct Notifications {
    /// `queued` (recorded for delivery, not yet delivered) or `none`; other values may appear.
    pub state: String,
    pub recipients: u64,
}

#[derive(Clone, Debug, Serialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct AppleVerification {
    /// Whether `codesign --verify` and `security cms -D` ran and accepted the app.
    pub ran: bool,
    /// Why they did not run; null when they did.
    pub reason: Option<String>,
}
