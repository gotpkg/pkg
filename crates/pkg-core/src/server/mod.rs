//! A pkg server: logging in, reading its catalog and devices, managing its members, publishing,
//! and re-signing. The crate documentation's "Server operations" section is the contract.

#[expect(dead_code, reason = "generated from the whole contract; pkg reads only some fields")]
mod api;
mod browser;
mod catalog;
mod connections;
mod context;
mod devices;
mod http;
mod ipa;
mod login;
mod members;
mod oauth;
mod origin;
mod publish;
mod resign;
mod secrets;
mod session;
mod version;

pub use catalog::{
    Compatibility, CompatibilityChange, MAX_PAGE, ReleaseNumbers, ServerApp, ServerAppDetails,
    ServerAppRequest, ServerApps, ServerAppsRequest, ServerRelease, ServerReleases,
};
pub use connections::ServerConnection;
pub use context::ServerContext;
pub(crate) use context::server_context;
pub use devices::{
    DeviceMember, DeviceRegistration, MissingApp, ServerDevice, ServerDevices, ServerDevicesRequest,
};
pub use login::{
    LoginReceipt, LogoutReceipt, ServerAccount, ServerLoginRequest, ServerLogoutRequest,
};
pub use members::{
    MemberAddReceipt, MemberAddRequest, MemberRemoveReceipt, MemberRemoveRequest, Revoked,
    ServerMember, ServerMembers, ServerMembersRequest,
};
pub use publish::{
    AppleVerification, BuildNumberSource, CurrentBuild, ExpectedCurrent, ExportMethod,
    ICloudEnvironment, Notifications, PublishReceipt, PublishRequest, PublishSource,
    PublishSourceKind, PublishedApp, PublishedArtifact, PublishedRelease, XcodeInputs,
};
pub use resign::{
    MIN_POLL, MissingDevice, ResignApp, ResignArtifact, ResignReceipt, ResignRequest,
    ResignTrigger, ResignedApp, SigningIdentity, WatchRequest, parse_interval,
};
pub use secrets::{PlatformSecrets, SECRET_SERVICE, SecretStore};
