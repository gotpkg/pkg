import Foundation

/// The releases the SDK has already prompted for automatically.
///
/// The SDK records a release before calling the app's preparation handler and never prompts for a recorded release
/// automatically again.
@MainActor
public protocol UpdatePromptStoring {
    /// Returns whether the SDK already prompted automatically for a release.
    func hasPrompted(for key: UpdatePromptKey) -> Bool

    /// Records that the SDK prompted automatically for a release.
    func recordPrompt(for key: UpdatePromptKey)
}

/// Identifies one automatic prompt: a release of an app from a server.
public struct UpdatePromptKey: Hashable, Sendable {
    /// The release's artifact ID.
    public let artifactID: String

    /// The app's bundle identifier.
    public let bundleIdentifier: String

    /// The server origin that offered the release.
    public let serverOrigin: URL

    /// Creates a prompt key.
    public init(serverOrigin: URL, bundleIdentifier: String, artifactID: String) {
        self.artifactID = artifactID
        self.bundleIdentifier = bundleIdentifier
        self.serverOrigin = serverOrigin
    }
}

/// Records automatic prompts in the app's `UserDefaults`, so they survive relaunches but not reinstallation.
@MainActor
public final class UserDefaultsUpdatePromptStore: UpdatePromptStoring {
    private let defaults: UserDefaults

    /// Creates a store backed by a defaults database.
    public init(defaults: UserDefaults = .standard) {
        self.defaults = defaults
    }

    /// Returns whether a prompt for the release is recorded.
    public func hasPrompted(for key: UpdatePromptKey) -> Bool {
        defaults.bool(forKey: Self.defaultsKey(for: key))
    }

    /// Records a prompt for the release.
    public func recordPrompt(for key: UpdatePromptKey) {
        defaults.set(true, forKey: Self.defaultsKey(for: key))
    }

    private static func defaultsKey(for key: UpdatePromptKey) -> String {
        let scope = [key.serverOrigin.absoluteString, key.bundleIdentifier, key.artifactID]
            .map { Data($0.utf8).base64EncodedString() }
            .joined(separator: ".")
        return "dev.gotpkg.PkgAppUpdates.prompted.\(scope)"
    }
}
