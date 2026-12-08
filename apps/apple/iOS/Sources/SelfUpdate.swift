import Observation
import PkgAppUpdates
import StoreFeature

/// pkg's own updates through the same SDK any app can embed, reading the shared item pkg keeps.
@MainActor
@Observable
final class SelfUpdate: SelfUpdating {
    private let controller: UpdateController
    /// The release whose installation iOS accepted; iOS confirms the rest.
    private var requestedArtifactID: String?

    /// `nil` when this build cannot check: without a signing team the shared group has no team
    /// prefix, as in simulator builds.
    init?(keychainAccessGroup: String) {
        guard let configuration = try? UpdateConfiguration(keychainAccessGroup: keychainAccessGroup)
        else { return nil }
        controller = UpdateController(configuration: configuration)
    }

    var summary: SelfUpdateSummary {
        if controller.isChecking { return .checking }
        switch controller.status {
        case .notChecked: return .notChecked
        case .upToDate: return .upToDate
        case .updateAvailable(let release) where release.artifactID == requestedArtifactID:
            return .installRequested
        case .updateAvailable(let release):
            return .available(version: release.version, build: release.build)
        case .pkgMustConnect: return .needsSignIn
        case .keychainEntitlementMissing, .credentialUnreadable, .teamMismatch:
            return .unavailable("This build of pkg can't check for its own updates.")
        case .originMismatch, .unknownApp:
            return .unavailable("This store doesn't offer this build of pkg.")
        case .updateUnavailable(let release, _):
            return .unavailable(
                "Version \(release.version) (\(release.build)) exists but can't be installed on this iPhone."
            )
        case .failed: return .failed("pkg couldn't check for its own updates.")
        }
    }

    func checkForUpdates() {
        Task { await controller.checkForUpdates() }
    }

    func installUpdate() {
        let artifactID = controller.availableRelease?.artifactID
        Task {
            if await controller.requestInstallation() == .handedOff {
                requestedArtifactID = artifactID
            }
        }
    }
}
