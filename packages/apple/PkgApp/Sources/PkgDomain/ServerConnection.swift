import Foundation

/// pkg's one active connection: the server a person confirmed, and the client installation pkg
/// created for signing in to it. Nothing here is secret; pkg persists it outside the keychain.
public struct ServerConnection: Codable, Equatable, Sendable {
    public let origin: ServerOrigin
    public let oauth: OAuthConfiguration
    /// A random identifier for one sign-in. Each sign-in gets a new one, so servers cannot link
    /// pkg's sign-ins to each other.
    public private(set) var clientInstallationID: String
    /// Whether the person opted in to notifications for this sign-in.
    public var notificationsEnabled: Bool

    public init(discovery: ServerDiscovery, clientInstallationID: String) {
        origin = discovery.origin
        oauth = discovery.oauth
        self.clientInstallationID = clientInstallationID
        notificationsEnabled = false
    }

    /// The same server with a new client installation and no notification opt-in.
    public func renewed(clientInstallationID: String) -> Self {
        var connection = self
        connection.clientInstallationID = clientInstallationID
        connection.notificationsEnabled = false
        return connection
    }
}
