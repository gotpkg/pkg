import Foundation

/// The latest settled result of checking for updates.
///
/// Every case is a state an app can show. The SDK never crashes for any of them.
public enum UpdateStatus: Equatable, Sendable {
    /// No check has finished since the controller was created.
    case notChecked

    /// The app lacks the keychain-sharing entitlement for ``UpdateConfiguration/keychainAccessGroup``.
    case keychainEntitlementMissing

    /// Pkg's shared item exists but could not be read, or is not a valid update credential.
    case credentialUnreadable

    /// The shared credential belongs to a server other than ``UpdateConfiguration/pinnedOrigin``.
    case originMismatch(expected: URL, actual: URL)

    /// The server says the app's team is not the team the operator's pkg build is signed by.
    case teamMismatch

    /// Pkg must connect to the server before the app can check: its shared credential is missing, expired, or revoked.
    ///
    /// ``UpdateController/openPkg()`` opens pkg, which signs in or refreshes the credential.
    case pkgMustConnect(PkgConnectionReason)

    /// The server has no app with this team and bundle identifier.
    case unknownApp

    /// The running build is the newest eligible build.
    case upToDate

    /// A newer eligible release can be installed.
    case updateAvailable(UpdateRelease)

    /// A newer release exists but cannot be installed on this device.
    case updateUnavailable(UpdateRelease, UpdateUnavailableReason)

    /// The check failed.
    case failed(UpdateFailure)
}

/// Why pkg must connect to the server.
public enum PkgConnectionReason: Equatable, Sendable {
    /// Pkg has not stored a shared update credential, or the server does not know it.
    case credentialMissing
    /// The shared update credential has expired; pkg renews it when it is next active.
    case credentialExpired
    /// The shared update credential was revoked, for example by signing out of pkg or switching servers.
    case credentialRevoked
}

/// Why a newer release cannot be installed on this device.
public enum UpdateUnavailableReason: Equatable, Sendable {
    /// The release's provisioning profile has expired.
    case expired
    /// The release needs a newer iOS version than this device runs.
    case requiresNewerOperatingSystem
    /// The server gave a reason this release of the SDK does not recognize.
    case unrecognized(String)
}
