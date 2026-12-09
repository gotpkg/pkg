import Foundation
import Observation
import PkgDomain

/// pkg's one server connection and its sign-in: the product state every screen shares.
///
/// The composition root owns the one instance. Screens read ``state`` and ``api``; only the
/// session's operations change them. apps/apple/README.md is the contract.
@MainActor
@Observable
public final class ServerSession {
    public enum State: Equatable, Sendable {
        case notConnected
        case signedOut(ServerConnection)
        case signingIn(ServerConnection)
        case signedIn(ServerConnection)

        public var connection: ServerConnection? {
            switch self {
            case .notConnected: nil
            case .signedOut(let connection), .signingIn(let connection),
                .signedIn(let connection):
                connection
            }
        }
    }

    /// What a connection link asks of the person, waiting for them to act on it.
    public enum LinkRequest: Equatable, Sendable {
        /// Connect to this server; pkg has no connection.
        case connect(ServerOrigin)
        /// End the active connection and connect to another server, if the person confirms.
        case switchServer(to: ServerOrigin)
    }

    public private(set) var state: State
    public private(set) var notice: SessionNotice?
    public private(set) var linkRequest: LinkRequest?
    /// The signed-in connection's API, or `nil` while not signed in.
    public private(set) var api: (any ServerAPI)?

    @ObservationIgnored private let services: SessionServices
    @ObservationIgnored private let webAuthentication: any WebAuthenticating
    @ObservationIgnored private var tokens: TokenSource?
    @ObservationIgnored private var isCompletingSignIn = false

    public init(services: SessionServices, webAuthentication: any WebAuthenticating) {
        self.services = services
        self.webAuthentication = webAuthentication
        guard let connection = services.connections.load() else {
            state = .notConnected
            return
        }
        state = .signedOut(connection)
        if let saved = try? services.secrets.tokens(for: connection) {
            startSession(connection, tokens: saved)
        }
    }

    public var connection: ServerConnection? { state.connection }

    public func dismissNotice() {
        notice = nil
    }

    public func dismissLinkRequest() {
        linkRequest = nil
    }

    // MARK: Connecting

    /// Makes the server the person confirmed the active connection and starts signing in. An
    /// active connection to another server is signed out first; its shared item is gone before
    /// the new server is asked for anything.
    public func connect(to discovery: ServerDiscovery) async {
        linkRequest = nil
        if let current = connection, current.origin != discovery.origin {
            await disconnect(keepingServer: false)
        }
        if case .signedIn(let current) = state, current.origin == discovery.origin { return }
        let connection = ServerConnection(
            discovery: discovery,
            clientInstallationID: services.newClientInstallationID()
        )
        services.connections.save(connection)
        state = .signedOut(connection)
        signIn()
    }

    /// Handles a URL opened with pkg's scheme: an OAuth callback or a connection link.
    public func handle(_ url: URL) async {
        if AuthorizationCallback.isCallback(url) {
            await completeSignIn(with: url)
            return
        }
        do {
            follow(try ConnectionLink(url))
        } catch {
            notice = .linkRefused(error)
        }
    }

    private func follow(_ link: ConnectionLink) {
        guard let origin = link.origin else {
            renewSharedItem()
            return
        }
        switch state {
        case .notConnected:
            linkRequest = .connect(origin)
        case .signedOut(let connection), .signingIn(let connection),
            .signedIn(let connection):
            if connection.origin == origin {
                renewSharedItem()
            } else {
                linkRequest = .switchServer(to: origin)
            }
        }
    }

    // MARK: Signing in

    /// Opens the server's sign-in for the active connection with a new client installation.
    public func signIn() {
        guard case .signedOut(let previous) = state else { return }
        let connection = previous.renewed(clientInstallationID: services.newClientInstallationID())
        let pending = PendingAuthorization(
            origin: connection.origin,
            oauth: connection.oauth,
            stateBytes: services.randomBytes(32),
            verifierBytes: services.randomBytes(32),
            createdAt: services.now()
        )
        do {
            try services.secrets.save(pending)
        } catch {
            notice = .keychainFailed
            return
        }
        services.connections.save(connection)
        state = .signingIn(connection)
        let webAuthentication = webAuthentication
        Task { [weak self] in
            do {
                let callback = try await webAuthentication.authenticate(
                    at: pending.authorizationURL
                )
                await self?.completeSignIn(with: callback)
            } catch {
                self?.browserEnded(error)
            }
        }
    }

    /// The browser closed without a callback, or a callback through Safari ended it.
    private func browserEnded(_ error: any Error) {
        guard case .signingIn(let connection) = state, !isCompletingSignIn else { return }
        try? services.secrets.deletePendingAuthorization()
        state = .signedOut(connection)
        if !(error is CancellationError) { notice = .signInFailed(error.localizedDescription) }
    }

    private func completeSignIn(with url: URL) async {
        guard !isCompletingSignIn else {
            notice = .callbackRejected(.noPendingRequest)
            return
        }
        let connection = connection
        let pending = (try? services.secrets.pendingAuthorization())
            .flatMap { $0?.origin == connection?.origin ? $0 : nil }
        let code: String
        do {
            code = try AuthorizationCallback.code(from: url, answering: pending, at: services.now())
        } catch {
            reject(error, pending: pending)
            return
        }
        guard let pending, let connection else { return }
        try? services.secrets.deletePendingAuthorization()
        isCompletingSignIn = true
        defer { isCompletingSignIn = false }
        webAuthentication.cancel()
        state = .signingIn(connection)
        do {
            let tokens = try await services.tokenEndpoint.exchange(code: code, for: pending)
            try services.secrets.save(tokens, for: connection)
            startSession(connection, tokens: tokens)
        } catch {
            state = .signedOut(connection)
            notice = .signInFailed(error.localizedDescription)
            return
        }
        await establishSharedItem(for: connection)
    }

    /// A refused callback changes nothing, unless it ends the pending request it answered.
    private func reject(_ rejection: CallbackRejection, pending: PendingAuthorization?) {
        notice = .callbackRejected(rejection)
        switch rejection {
        case .expired, .authorizationFailed:
            try? services.secrets.deletePendingAuthorization()
            webAuthentication.cancel()
            if case .signingIn(let connection) = state { state = .signedOut(connection) }
        default:
            break
        }
    }

    private func startSession(_ connection: ServerConnection, tokens saved: TokenSet) {
        let tokens = TokenSource(
            tokens: saved,
            connection: connection,
            endpoint: services.tokenEndpoint,
            secrets: services.secrets,
            sessionEnded: { [weak self] in await self?.sessionDidEnd() }
        )
        self.tokens = tokens
        api = services.apiFactory.makeAPI(for: connection, tokens: tokens)
        state = .signedIn(connection)
    }

    private func sessionDidEnd() async {
        guard connection != nil else { return }
        await disconnect(keepingServer: true, revokingRemotely: false)
        notice = .sessionEnded
    }

    // MARK: The shared update item

    private func establishSharedItem(for connection: ServerConnection) async {
        guard let api else { return }
        do {
            let outcome = try await UpdateCredentialKeeper(items: services.sharedItems)
                .establish(for: connection, api: api)
            if case .foundNotRevoked(let expiresAt) = outcome {
                notice = .previousCredentialNotRevoked(expiresAt: expiresAt)
            }
        } catch {
            notice = .sharedItemUnavailable
        }
    }

    /// Renews the shared item when it needs it. Call it whenever pkg becomes active.
    public func renewSharedItem() {
        guard case .signedIn(let connection) = state, let api else { return }
        let keeper = UpdateCredentialKeeper(items: services.sharedItems)
        let now = services.now()
        Task { [weak self] in
            do {
                try await keeper.renewIfNeeded(for: connection, api: api, at: now)
            } catch ServerAPIError.sessionEnded {
                return
            } catch {
                self?.notice = .sharedItemUnavailable
            }
        }
    }

    // MARK: Notifications

    /// The app a notification refers to, when it names the active, signed-in server. Anything
    /// else in the notification is ignored, and a notification for another server opens nothing.
    public func appID(for reference: NotificationReference) -> String? {
        guard case .signedIn(let connection) = state, connection.origin == reference.origin else {
            return nil
        }
        return reference.appID
    }

    /// Records the notification opt-in for the signed-in connection.
    public func setNotificationsEnabled(_ enabled: Bool) {
        guard case .signedIn(var connection) = state else { return }
        connection.notificationsEnabled = enabled
        services.connections.save(connection)
        state = .signedIn(connection)
    }

    /// The signed-in connection's notification content key, made on first use. A key left by an
    /// earlier sign-in to the same server is replaced.
    public func notificationContentKey() throws -> NotificationContentKey? {
        guard case .signedIn(let connection) = state else { return nil }
        let client = connection.clientInstallationID
        if let key = try services.secrets.notificationContentKey(for: connection.origin),
            key.clientInstallationID == client
        {
            return key
        }
        let key = NotificationContentKey.random(for: client)
        try services.secrets.save(key, for: connection.origin)
        return key
    }

    /// Deletes the connection's notification content key, so notifications already sent show
    /// only their generic alert.
    public func forgetNotificationContentKey() {
        guard let connection else { return }
        try? services.secrets.deleteNotificationContentKey(for: connection.origin)
    }

    // MARK: Signing out

    /// Ends the signed-in connection and keeps the server selected for signing in again.
    public func signOut() async {
        await disconnect(keepingServer: true)
    }

    /// Ends the connection and forgets the server.
    public func forgetServer() async {
        await disconnect(keepingServer: false)
    }

    /// Removes everything the connection keeps on this iPhone first, then asks the server to
    /// revoke the client's access with the tokens it held. When the server cannot confirm it,
    /// ``notice`` says so.
    private func disconnect(keepingServer: Bool, revokingRemotely: Bool = true) async {
        guard let connection else { return }
        let api = api
        let tokens = tokens
        webAuthentication.cancel()
        var removed = true
        for remove in [
            { try self.services.secrets.deleteTokens(for: connection) },
            { try self.services.secrets.deletePendingAuthorization() },
            { try self.services.secrets.deleteNotificationContentKey(for: connection.origin) },
            { try self.services.sharedItems.delete() },
        ] {
            do { try remove() } catch { removed = false }
        }
        self.api = nil
        self.tokens = nil
        linkRequest = nil
        let next =
            keepingServer
            ? connection.renewed(clientInstallationID: services.newClientInstallationID()) : nil
        services.connections.save(next)
        state = next.map { .signedOut($0) } ?? .notConnected
        notice = removed ? nil : .keychainFailed
        guard let api, let tokens else { return }
        await tokens.close()
        defer { api.invalidate() }
        guard revokingRemotely else { return }
        let confirmed = await revoke(connection, api: api, tokens: tokens)
        if !confirmed, removed { notice = .revocationUnconfirmed }
    }

    private func revoke(
        _ connection: ServerConnection,
        api: any ServerAPI,
        tokens: TokenSource
    ) async -> Bool {
        var confirmed = true
        do {
            try await api.deleteClient(connection.clientInstallationID)
        } catch {
            confirmed = false
        }
        do {
            try await services.tokenEndpoint.revoke(
                refreshToken: await tokens.current.refreshToken,
                with: connection.oauth
            )
        } catch {
            confirmed = false
        }
        return confirmed
    }
}
