import Foundation
import PkgDomain
import PkgFeature
import PkgTestSupport
import Testing

@MainActor
@Suite("Signing out and switching servers", .timeLimit(.minutes(1)))
struct SignOutTests {
    @Test("signing out removes local state, then revokes the client and its refresh token")
    func signOut() async throws {
        let harness = SessionHarness()
        await harness.signIn()
        let made = try #require(harness.apis.last)
        let refresh = await made.tokens.current.refreshToken

        let origin = made.connection.origin
        try harness.secrets.save(.random(for: made.connection.clientInstallationID), for: origin)

        await harness.session.signOut()

        #expect(harness.secrets.allTokens.isEmpty)
        #expect(try harness.secrets.notificationContentKey(for: origin) == nil)
        #expect(harness.sharedItems.current == nil)
        #expect(harness.session.api == nil)
        #expect(made.api.arguments(of: .deleteClient) == [made.connection.clientInstallationID])
        #expect(harness.tokenEndpoint.state.withLock { $0.revoked } == [refresh])
        #expect(made.api.isInvalidated)
        #expect(harness.session.notice == nil)
        guard case .signedOut(let kept) = harness.session.state else {
            Issue.record("expected signed out, got \(harness.session.state)")
            return
        }
        #expect(kept.origin == made.connection.origin)
        #expect(kept.clientInstallationID != made.connection.clientInstallationID)
        #expect(!kept.notificationsEnabled)
    }

    @Test(
        "offline, signing out still removes everything locally and says revocation is unconfirmed"
    )
    func offline() async throws {
        let harness = SessionHarness()
        await harness.signIn()
        let made = try #require(harness.apis.last)
        made.api.fail(.deleteClient, with: .offline)
        harness.tokenEndpoint.state.withLock { $0.revocationFailure = .offline }

        await harness.session.signOut()

        #expect(harness.secrets.allTokens.isEmpty)
        #expect(harness.secrets.storedPending == nil)
        #expect(harness.sharedItems.current == nil)
        #expect(harness.session.api == nil)
        #expect(harness.session.notice == .revocationUnconfirmed)
    }

    @Test("switching servers signs out of the first before the second is asked for anything")
    func switchServers() async throws {
        let harness = SessionHarness()
        await harness.signIn(to: "first.example")
        let first = try #require(harness.apis.last)

        await harness.session.connect(to: Fixtures.discovery("second.example"))

        #expect(first.api.arguments(of: .deleteClient) == [first.connection.clientInstallationID])
        #expect(first.api.isInvalidated)
        #expect(harness.sharedItems.current == nil)
        #expect(harness.secrets.allTokens.isEmpty)
        await wait { harness.browser.isOpen }
        let pending = try #require(harness.secrets.storedPending)
        #expect(pending.origin == Fixtures.origin("second.example"))

        harness.browser.complete(with: Fixtures.callback(answering: pending))
        await wait { harness.sharedItems.current?.origin == Fixtures.origin("second.example") }

        let second = try #require(harness.apis.last)
        #expect(second.api !== first.api)
        #expect(second.connection.origin == Fixtures.origin("second.example"))
        #expect(harness.secrets.allTokens.map(\.accessToken) == ["access-second.example-2"])
        #expect(second.api.arguments(of: .revokeFoundUpdateCredential).isEmpty)
    }

    @Test("the first server's tokens are never visible to the second connection")
    func tokenIsolation() async throws {
        let harness = SessionHarness()
        await harness.signIn(to: "first.example")
        let first = try #require(harness.apis.last).connection
        await harness.signIn(to: "second.example")
        let second = try #require(harness.apis.last).connection

        #expect(try harness.secrets.tokens(for: first) == nil)
        #expect(try harness.secrets.tokens(for: second) != nil)
        #expect(
            try harness.secrets.tokens(
                for: Fixtures.connection("second.example", client: first.clientInstallationID)
            )
                == nil
        )
    }

    @Test("a server that stops honoring the refresh token ends the session locally")
    func sessionEnded() async throws {
        let harness = SessionHarness()
        await harness.signIn()
        let made = try #require(harness.apis.last)
        harness.tokenEndpoint.state.withLock { $0.refreshFailure = .invalidGrant }

        await #expect(throws: ServerAPIError.sessionEnded) {
            try await made.tokens.accessToken(replacing: made.tokens.current.accessToken)
        }

        await wait { harness.session.api == nil }
        #expect(harness.secrets.allTokens.isEmpty)
        #expect(harness.sharedItems.current == nil)
        #expect(harness.session.notice == .sessionEnded)
        #expect(made.api.arguments(of: .deleteClient).isEmpty)
    }

    @Test("forgetting a signed-out server returns to no connection")
    func forget() async {
        let harness = SessionHarness(connection: Fixtures.connection())
        await harness.session.forgetServer()
        #expect(harness.session.state == .notConnected)
        #expect(harness.connections.saved == nil)
    }
}

@MainActor
@Suite("Token refresh", .timeLimit(.minutes(1)))
struct TokenRefreshTests {
    @Test("concurrent rejections share one refresh, saved for the connection")
    func coalesced() async throws {
        let harness = SessionHarness()
        await harness.signIn()
        let made = try #require(harness.apis.last)
        let rejected = await made.tokens.current.accessToken

        async let first = made.tokens.accessToken(replacing: rejected)
        async let second = made.tokens.accessToken(replacing: rejected)
        let (a, b) = try await (first, second)

        #expect(a == b)
        #expect(harness.tokenEndpoint.state.withLock { $0.refreshes } == 1)
        #expect(try harness.secrets.tokens(for: made.connection)?.accessToken == a)
    }
}
