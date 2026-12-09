import Foundation

/// The OAuth tokens of one signed-in connection. pkg keeps them only in the keychain.
public struct TokenSet: Codable, Equatable, Sendable {
    public let accessToken: String
    /// Rotated by every refresh; the previous one stops working.
    public let refreshToken: String

    public init(accessToken: String, refreshToken: String) {
        self.accessToken = accessToken
        self.refreshToken = refreshToken
    }
}
