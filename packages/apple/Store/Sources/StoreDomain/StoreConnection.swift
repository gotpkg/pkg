import Foundation

/// pkg's one active connection: the store a person confirmed, and the client installation pkg
/// created for signing in to it. Nothing here is secret; pkg persists it outside the keychain.
public struct StoreConnection: Codable, Equatable, Sendable {
    public let origin: StoreOrigin
    /// The name the store reported when the person confirmed it.
    public let storeName: String
    public let oauth: OAuthConfiguration
    /// A random identifier for one sign-in. Each sign-in gets a new one, so stores cannot link
    /// pkg's sign-ins to each other.
    public private(set) var clientInstallationID: String
    /// Whether the person opted in to notifications for this sign-in.
    public var notificationsEnabled: Bool

    public init(discovery: StoreDiscovery, clientInstallationID: String) {
        origin = discovery.origin
        storeName = discovery.name
        oauth = discovery.oauth
        self.clientInstallationID = clientInstallationID
        notificationsEnabled = false
    }

    /// The same store with a new client installation and no notification opt-in.
    public func renewed(clientInstallationID: String) -> Self {
        var connection = self
        connection.clientInstallationID = clientInstallationID
        connection.notificationsEnabled = false
        return connection
    }
}
