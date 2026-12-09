import Foundation

/// A reason ``UpdateConfiguration`` refused its settings.
public enum UpdateConfigurationError: Error, Equatable, Sendable {
    /// The check interval is shorter than ``UpdateConfiguration/minimumCheckInterval``.
    case checkIntervalTooShort(Duration)
    /// The bundle's `CFBundleVersion` is missing or does not have one to three numeric components.
    case invalidBuild(String?)
    /// The access group does not start with a 10-character team identifier followed by a period.
    case invalidKeychainAccessGroup(String)
    /// The pinned origin is not an HTTPS origin: a scheme, host, and optional port with no path, query, or user.
    case invalidPinnedOrigin(URL)
    /// The bundle's `CFBundleShortVersionString` is missing or does not have one to three numeric components.
    case invalidVersion(String?)
    /// The bundle has no bundle identifier.
    case missingBundleIdentifier
}
