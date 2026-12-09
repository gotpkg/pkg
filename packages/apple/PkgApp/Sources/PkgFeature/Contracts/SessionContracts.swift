import Foundation
import PkgDomain

/// Reads a server's discovery document (`GET /api/server`) and checks it against the origin asked.
public protocol ServerDiscovering: Sendable {
    func discover(_ origin: ServerOrigin) async throws -> ServerDiscovery
}

/// The browser part of sign-in: `ASWebAuthenticationSession` in the app.
@MainActor
public protocol WebAuthenticating: AnyObject {
    /// Opens `url` and returns the callback URL it ends at. Throws `CancellationError` when the
    /// person closes the browser or ``cancel()`` ends it.
    func authenticate(at url: URL) async throws -> URL
    /// Ends a running authentication, for example when its callback arrived through Safari.
    func cancel()
}

/// The server's OAuth token and revocation endpoints, for the `pkg-ios` public client.
public protocol OAuthTokenEndpoint: Sendable {
    /// Exchanges an authorization code with the pending request's PKCE verifier.
    func exchange(code: String, for pending: PendingAuthorization) async throws -> TokenSet
    /// Refreshes with the rotating refresh token. Throws ``OAuthTokenError/invalidGrant`` when the
    /// server no longer honors it.
    func refresh(_ tokens: TokenSet, with oauth: OAuthConfiguration) async throws -> TokenSet
    /// Revokes a refresh token and the access tokens issued with it (RFC 7009).
    func revoke(refreshToken: String, with oauth: OAuthConfiguration) async throws
}

public enum OAuthTokenError: Error, Equatable, Sendable {
    /// The code or refresh token is invalid, expired, revoked or for another client.
    case invalidGrant
    /// The token endpoint answered with another OAuth error.
    case refused(String)
    case malformedResponse
}

/// pkg's own keychain items: each connection's tokens and notification content key, and the one
/// pending authorization.
public protocol SessionSecrets: Sendable {
    func tokens(for connection: ServerConnection) throws -> TokenSet?
    func save(_ tokens: TokenSet, for connection: ServerConnection) throws
    func deleteTokens(for connection: ServerConnection) throws
    func pendingAuthorization() throws -> PendingAuthorization?
    func save(_ pending: PendingAuthorization) throws
    func deletePendingAuthorization() throws
    func notificationContentKey(for origin: ServerOrigin) throws -> NotificationContentKey?
    func save(_ key: NotificationContentKey, for origin: ServerOrigin) throws
    func deleteNotificationContentKey(for origin: ServerOrigin) throws
}

/// The shared update item in pkg's keychain access group.
public protocol SharedUpdateItemStoring: Sendable {
    /// The item, or `nil` when there is none or it is not a valid item.
    func read() throws -> SharedUpdateItem?
    func write(_ item: SharedUpdateItem) throws
    func delete() throws
}

/// Where pkg persists its one nonsecret connection record.
public protocol ConnectionStoring: Sendable {
    func load() -> ServerConnection?
    func save(_ connection: ServerConnection?)
}

/// Builds the authenticated API for one signed-in connection. Each call returns a client with a
/// URL session of its own, so nothing one connection cached or set reaches another.
public protocol ServerAPIFactory: Sendable {
    func makeAPI(for connection: ServerConnection, tokens: TokenSource) -> any ServerAPI
}
