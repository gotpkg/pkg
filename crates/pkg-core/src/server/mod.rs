//! A pkg server: logging in, reading its catalog and devices, managing its members, groups, and who
//! may download each app, publishing, and re-signing. The crate documentation's "Server
//! operations" section is the contract.

mod access;
#[expect(dead_code, reason = "generated from the whole contract; pkg reads only some fields")]
mod api;
mod browser;
mod catalog;
mod connections;
mod context;
mod devices;
mod groups;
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

pub use access::{AccessApp, AccessChange, AppAccess, AppAccessRequest};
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
pub use groups::{
    GroupApp, GroupCreateReceipt, GroupCreateRequest, GroupDeleteReceipt, GroupDeleteRequest,
    GroupMembers, GroupMembersRequest, GroupMembershipReceipt, GroupMembershipRequest,
    GroupReference, GroupRenameReceipt, GroupRenameRequest, MembershipChange, ServerGroup,
    ServerGroups, ServerGroupsRequest,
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
    ICloudEnvironment, Notifications, PresenceSchemes, PublishReceipt, PublishRequest,
    PublishSource, PublishSourceKind, PublishedApp, PublishedArtifact, PublishedArtwork,
    PublishedRelease, XcodeInputs,
};
pub use resign::{
    MIN_POLL, MissingDevice, ResignApp, ResignArtifact, ResignReceipt, ResignRequest,
    ResignTrigger, ResignedApp, SigningIdentity, WatchRequest, parse_interval,
};
pub use secrets::{PlatformSecrets, SECRET_SERVICE, SecretStore};
