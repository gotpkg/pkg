import Foundation
import PkgDomain

/// Everything a ``ServerSession`` reaches outside itself. The composition root supplies the real
/// services; tests supply doubles.
public struct SessionServices: Sendable {
    public let connections: any ConnectionStoring
    public let secrets: any SessionSecrets
    public let sharedItems: any SharedUpdateItemStoring
    public let tokenEndpoint: any OAuthTokenEndpoint
    public let apiFactory: any ServerAPIFactory
    public let now: @Sendable () -> Date
    /// Cryptographically secure random bytes.
    public let randomBytes: @Sendable (Int) -> [UInt8]
    public let newClientInstallationID: @Sendable () -> String

    public init(
        connections: any ConnectionStoring,
        secrets: any SessionSecrets,
        sharedItems: any SharedUpdateItemStoring,
        tokenEndpoint: any OAuthTokenEndpoint,
        apiFactory: any ServerAPIFactory,
        now: @escaping @Sendable () -> Date = { .now },
        randomBytes: @escaping @Sendable (Int) -> [UInt8] = { count in
            var generator = SystemRandomNumberGenerator()
            return (0..<count).map { _ in UInt8.random(in: .min ... .max, using: &generator) }
        },
        newClientInstallationID: @escaping @Sendable () -> String = {
            UUID().uuidString.lowercased()
        }
    ) {
        self.connections = connections
        self.secrets = secrets
        self.sharedItems = sharedItems
        self.tokenEndpoint = tokenEndpoint
        self.apiFactory = apiFactory
        self.now = now
        self.randomBytes = randomBytes
        self.newClientInstallationID = newClientInstallationID
    }
}
