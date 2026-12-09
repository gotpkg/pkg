import Foundation

/// A build the server offers in place of the running one.
public struct UpdateRelease: Equatable, Identifiable, Sendable {
    /// The server's identifier for the signed artifact; installation grants name exactly this artifact.
    public let artifactID: String

    /// The build number.
    public let build: String

    /// The lowest iOS version the release supports, such as `17.0`.
    public let minimumOSVersion: String

    /// The release notes, which may be empty.
    public let notes: String

    /// The expiry of the release's provisioning profile; iOS refuses to install or launch it afterward.
    public let profileExpiresAt: Date

    /// When the release was published.
    public let publishedAt: Date

    /// The origin of the server that offered the release.
    public let serverOrigin: URL

    /// The marketing version.
    public let version: String

    /// The artifact ID.
    public var id: String {
        artifactID
    }
}
