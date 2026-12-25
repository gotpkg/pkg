import Foundation
import PkgDomain
import PkgFeature

/// The words pkg uses for states and failures, shared by SwiftUI content and UIKit views.
public enum PkgCopy {
    public static func notice(_ notice: SessionNotice) -> (title: String, message: String) {
        switch notice {
        case .callbackRejected(let rejection):
            ("Sign-In Not Completed", callback(rejection))
        case .linkRefused(let error):
            ("Link Not Opened", link(error))
        case .signInFailed(let message):
            ("Sign-In Failed", message)
        case .revocationUnconfirmed:
            (
                "Signed Out on This iPhone",
                "pkg removed your sign-in, its update credential and its notifications from this iPhone, but couldn't reach the server to confirm that it revoked them."
            )
        case .sessionEnded:
            ("Signed Out", "The server no longer accepts this sign-in. Sign in again to continue.")
        case .previousCredentialNotRevoked(let expiresAt):
            (
                "Earlier Credential Still Active",
                "pkg replaced an update credential left by an earlier sign-in but couldn't revoke it. It stops working \(expiresAt.formatted(date: .abbreviated, time: .shortened))."
            )
        case .sharedItemUnavailable:
            (
                "In-App Updates Unavailable",
                "Apps that update themselves can't use pkg's sign-in right now. pkg tries again the next time you open it."
            )
        case .keychainFailed:
            ("Keychain Error", "pkg couldn't store or remove a credential in the keychain.")
        }
    }

    static func callback(_ rejection: CallbackRejection) -> String {
        switch rejection {
        case .notACallback, .noPendingRequest:
            "pkg wasn't waiting for this sign-in. Start signing in from pkg."
        case .stateMismatch, .issuerMismatch, .carriesToken, .missingCode:
            "The sign-in response didn't match the request pkg made, so pkg ignored it."
        case .expired:
            "The sign-in took too long. Start again from pkg."
        case .authorizationFailed(let error, let description):
            description ?? "The server refused the sign-in (\(error))."
        }
    }

    static func link(_ error: ConnectionLinkError) -> String {
        switch error {
        case .notAConnectionLink, .missingParameter:
            "This isn't a pkg connection link."
        case .unexpectedParameter:
            "This link carries more than a server's address, so pkg didn't open it."
        case .invalidOrigin:
            "pkg connects only to servers at an https address."
        case .unsupportedProtocol:
            "This server needs a newer version of pkg."
        }
    }

    public static func failure(_ failure: LoadFailure) -> String {
        switch failure {
        case .offline: "pkg couldn't reach the server. Check your connection and try again."
        case .notFound: "The server no longer offers this."
        case .sessionEnded: "Sign in again to continue."
        case .incompatible: incompatible
        case .refused(_, let detail): detail.isEmpty ? "The server refused the request." : detail
        case .failed(let message): message
        }
    }

    public static func connect(_ failure: ConnectFailure) -> String {
        switch failure {
        case .invalidAddress(.notHTTPS): "pkg connects only to servers at an https address."
        case .invalidAddress(.credentialsNotAllowed): "Leave out the user name and password."
        case .invalidAddress: "Enter the server's address, such as pkg.example.com."
        case .unreachable: "pkg couldn't reach that address."
        case .refused(.differentOrigin): "That server says it's at a different address."
        case .refused(.unsupportedProtocol): "That server needs a newer version of pkg."
        case .refused(.clientMismatch), .refused(.foreignEndpoint):
            "That server isn't set up for pkg's sign-in."
        case .notAServer:
            "That address doesn't answer as a pkg server. Check it, or install the newest pkg from the server's website."
        case .failed(let message): message
        }
    }

    public static func handoff(_ failure: HandoffFailure) -> String {
        switch failure {
        case .handlerUnavailable:
            "This iPhone couldn't open the installation request. Installing apps may be turned off in Screen Time."
        case .grantExpired:
            "The installation link expired. Request installation again."
        case .buildUnavailable:
            "The server no longer offers this build."
        case .offline:
            "pkg couldn't reach the server. Check your connection and try again."
        case .sessionEnded:
            "Sign in again to request installation."
        case .incompatible:
            incompatible
        case .failed(let message):
            message
        }
    }

    /// An answer from the server that this pkg doesn't understand, usually because one of them
    /// is newer than the other.
    static let incompatible =
        "pkg didn't understand the server's answer. Install the newest pkg from the server's website, then try again."

    public static let requested =
        "Installation requested. Confirm in the iOS prompt, then watch the Home Screen. If iOS says it can't install the app, request it again; if it still can't, this iPhone is probably not in the build's provisioning profile."

    /// The request's outcome in a sentence, for a list where the app's page isn't showing.
    public static func requestedBriefly(_ name: String) -> String {
        "Installation of \(name) requested. Confirm in the iOS prompt."
    }

    public static func installability(_ installability: Installability) -> String? {
        switch installability {
        case .installable: nil
        case .withdrawn: "The operator withdrew this build."
        case .profileExpired(let date):
            "This build's provisioning profile expired \(date.formatted(date: .abbreviated, time: .omitted)). The operator must publish a new build."
        case .requiresNewerOS(let version): "This build needs iOS \(version) or later."
        case .unavailable: "This build isn't available for installation."
        }
    }

    /// The reason in a few words, for a list row.
    public static func shortInstallability(_ installability: Installability) -> String? {
        switch installability {
        case .installable: nil
        case .withdrawn: "Withdrawn"
        case .profileExpired: "Profile expired"
        case .requiresNewerOS(let version): "Needs iOS \(version)"
        case .unavailable: "Unavailable"
        }
    }

    public static func audience(_ audience: Audience) -> String {
        switch audience {
        case .allMembers: "All members"
        case .groups(let names): names.formatted(.list(type: .or))
        case .administratorsOnly: "Administrators only"
        }
    }

    public static func signingMode(_ mode: Artifact.SigningMode) -> String {
        switch mode {
        case .development: "Development"
        case .adHoc: "Ad Hoc"
        case .other(let name): name
        }
    }

    public static func compatibility(_ change: CompatibilityChange) -> String {
        switch change.kind {
        case .iCloudContainers:
            "This build uses different iCloud containers. Data in the previous containers won't appear."
        case .iCloudEnvironment:
            "This build syncs with a different iCloud environment. Data synced in the previous environment won't appear."
        case .pushEnvironment:
            "This build receives notifications through a different push environment."
        case .appGroups:
            "This build uses different app groups. Data shared with related apps may not appear."
        case .keychainAccessGroups:
            "This build uses different keychain groups. Saved sign-ins may not carry over."
        case .associatedDomains:
            "This build handles different web links and passkey domains."
        case .other(let kind):
            "This build changes \(kind)."
        }
    }

    public static func localState(_ state: LocalAppState) -> String {
        let suffix =
            state.observedAt.map {
                " · Checked \($0.formatted(date: .abbreviated, time: .shortened))"
            } ?? ""
        switch state.presence {
        case .unknown: return "This iPhone: Unknown" + suffix
        case .notInstalled: return "This iPhone: Not installed" + suffix
        case .installed:
            switch state.build {
            case .unknown: return "This iPhone: Installed · Build unknown" + suffix
            case .exact(let version, let build):
                return "This iPhone: Installed \(version) (\(build)) · Bundle read" + suffix
            case .localLaunch(let version, let build):
                return "This iPhone: Installed \(version) (\(build)) · Launched here" + suffix
            }
        }
    }

    public static let earlierBuild = "An older build may not work with data a newer build saved."

    public static let replacesCopy =
        "Installing replaces a copy of this app from the same developer on your iPhone and keeps its data. A build installs only on iPhones registered for it."

    /// A size in one precision everywhere, such as "63.0 MB".
    public static func size(_ bytes: Int) -> String {
        let formatter = ByteCountFormatter()
        formatter.countStyle = .file
        formatter.zeroPadsFractionDigits = true
        return formatter.string(fromByteCount: Int64(bytes))
    }

    public static func notifications(_ status: NotificationsModel.Status) -> String? {
        switch status {
        case .off, .on, .turningOn, .turningOff: nil
        case .denied:
            "Notifications are off for pkg. Allow them in Settings to hear about new builds."
        case .unsupportedByServer:
            "This server can't send notifications to this build of pkg. Browsing and installing still work."
        case .unavailableInThisBuild:
            "This build of pkg can't receive notifications."
        case .failed(let reason):
            Self.failure(reason)
        }
    }

    public static func selfUpdate(_ summary: SelfUpdateSummary) -> String {
        switch summary {
        case .unavailable(let reason): reason
        case .notChecked: "Not checked yet"
        case .checking: "Checking…"
        case .upToDate: "pkg is up to date"
        case .available(let version, let build): "Version \(version) (\(build)) is available"
        case .installRequested: "Installation requested. Confirm in the iOS prompt."
        case .needsSignIn: "Sign in to check for pkg updates"
        case .failed(let message): message
        }
    }
}
