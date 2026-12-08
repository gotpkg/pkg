//! A private pkg store: logging in, reading its catalog, managing its members, and publishing.
//! The crate documentation's "Store operations" section is the contract.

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
    Compatibility, CompatibilityChange, MAX_PAGE, ReleaseNumbers, StoreApp, StoreAppDetails,
    StoreAppRequest, StoreApps, StoreAppsRequest, StoreRelease, StoreReleases,
};
pub use connections::StoreConnection;
pub use context::StoreContext;
pub(crate) use context::store_context;
pub use login::{LoginReceipt, LogoutReceipt, StoreAccount, StoreLoginRequest, StoreLogoutRequest};
pub use members::{
    MemberAddReceipt, MemberAddRequest, MemberRemoveReceipt, MemberRemoveRequest, Revoked,
    StoreMember, StoreMembers, StoreMembersRequest,
};
pub use publish::{
    AppleVerification, BuildNumberSource, CurrentBuild, ExpectedCurrent, ExportMethod,
    ICloudEnvironment, Notifications, PublishReceipt, PublishRequest, PublishSource,
    PublishSourceKind, PublishedApp, PublishedArtifact, PublishedRelease, XcodeInputs,
};
pub use secrets::{PlatformSecrets, SECRET_SERVICE, SecretStore};
