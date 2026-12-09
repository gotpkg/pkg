//! A pkg server: logging in, reading its catalog, managing its members, and publishing.
//! The crate documentation's "Server operations" section is the contract.

#[expect(dead_code, reason = "generated from the whole contract; pkg reads only some fields")]
mod api;
mod browser;
mod catalog;
mod connections;
mod context;
mod http;
mod ipa;
mod login;
mod members;
mod oauth;
mod origin;
mod publish;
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
pub use secrets::{PlatformSecrets, SECRET_SERVICE, SecretStore};
