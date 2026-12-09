import PkgDomain

/// The OAuth tokens of one signed-in connection, refreshed when the server rejects the access
/// token.
///
/// Concurrent callers share one refresh. Each refresh rotates the refresh token and is saved to
/// the keychain until ``close()``, after which tokens stay in memory only: signing out uses them
/// for the server's revocation requests without writing them back.
public actor TokenSource {
    private var tokens: TokenSet
    private var refreshing: Task<TokenSet, any Error>?
    private var isClosed = false
    private let connection: ServerConnection
    private let endpoint: any OAuthTokenEndpoint
    private let secrets: any SessionSecrets
    private let sessionEnded: @Sendable () async -> Void

    public init(
        tokens: TokenSet,
        connection: ServerConnection,
        endpoint: any OAuthTokenEndpoint,
        secrets: any SessionSecrets,
        sessionEnded: @escaping @Sendable () async -> Void
    ) {
        self.tokens = tokens
        self.connection = connection
        self.endpoint = endpoint
        self.secrets = secrets
        self.sessionEnded = sessionEnded
    }

    public var current: TokenSet { tokens }

    /// An access token to use after the server rejected `rejected`: the newer token when another
    /// caller already refreshed, otherwise a refreshed one. Throws ``ServerAPIError/sessionEnded``
    /// when the server no longer honors the refresh token.
    public func accessToken(replacing rejected: String) async throws -> String {
        if tokens.accessToken != rejected { return tokens.accessToken }
        if let refreshing { return try await refreshing.value.accessToken }
        let task = Task { [tokens, endpoint, connection] in
            try await endpoint.refresh(tokens, with: connection.oauth)
        }
        refreshing = task
        defer { refreshing = nil }
        do {
            let fresh = try await task.value
            tokens = fresh
            if !isClosed { try secrets.save(fresh, for: connection) }
            return fresh.accessToken
        } catch OAuthTokenError.invalidGrant {
            await endSession()
            throw ServerAPIError.sessionEnded
        }
    }

    /// Stops saving refreshed tokens and reporting an ended session.
    public func close() {
        isClosed = true
    }

    /// The server refused even a freshly refreshed token: the account lost access.
    public func endSession() async {
        guard !isClosed else { return }
        isClosed = true
        await sessionEnded()
    }
}
