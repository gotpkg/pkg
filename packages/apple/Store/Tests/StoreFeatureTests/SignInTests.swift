import Foundation
import StoreDomain
import StoreFeature
import StoreTestSupport
import Testing

@MainActor
@Suite("Signing in", .timeLimit(.minutes(1)))
struct SignInTests {
    @Test("confirming a store opens its authorization endpoint with a pending request saved first")
    func startsSignIn() async throws {
        let harness = SessionHarness()
        await harness.session.connect(to: Fixtures.discovery())
        await wait { harness.browser.isOpen }

        let pending = try #require(harness.secrets.storedPending)
        let opened = try #require(harness.browser.openedURLs.first)
        #expect(opened == pending.authorizationURL)
        #expect(pending.origin == Fixtures.origin())
        guard case .signingIn(let connection) = harness.session.state else {
            Issue.record("expected signing in, got \(harness.session.state)")
            return
        }
        #expect(harness.connections.saved == connection)
        #expect(harness.sharedItems.current == nil)
    }

    @Test("the browser's callback signs in, stores tokens by connection and writes the shared item")
    func completes() async throws {
        let harness = SessionHarness()
        await harness.signIn()

        guard case .signedIn(let connection) = harness.session.state else {
            Issue.record("expected signed in, got \(harness.session.state)")
            return
        }
        #expect(harness.secrets.storedPending == nil)
        #expect(
            try harness.secrets.tokens(for: connection)?.accessToken == "access-store.example-1"
        )
        let item = try #require(harness.sharedItems.current)
        #expect(item.origin == connection.origin)
        #expect(item.credential.contains(connection.clientInstallationID))
        #expect(harness.session.notice == nil)
    }

    @Test("a callback from Safari completes the pending request and closes the browser")
    func callbackFromMail() async throws {
        let harness = SessionHarness()
        await harness.session.connect(to: Fixtures.discovery())
        await wait { harness.browser.isOpen }
        let pending = try #require(harness.secrets.storedPending)

        await harness.session.handle(Fixtures.callback(answering: pending))

        #expect(harness.browser.cancellations >= 1)
        #expect(!harness.browser.isOpen)
        guard case .signedIn = harness.session.state else {
            Issue.record("expected signed in, got \(harness.session.state)")
            return
        }
        #expect(harness.tokenEndpoint.state.withLock { $0.exchanges.count } == 1)
        #expect(harness.session.notice == nil)
    }

    @Test("a callback after relaunch completes against the request kept in the keychain")
    func afterRelaunch() async throws {
        let first = SessionHarness()
        await first.session.connect(to: Fixtures.discovery())
        await wait { first.browser.isOpen }
        let pending = try #require(first.secrets.storedPending)
        let saved = try #require(first.connections.saved)

        let relaunched = SessionHarness(connection: saved)
        try relaunched.secrets.save(pending)
        #expect(relaunched.session.state == .signedOut(saved))
        await relaunched.session.handle(Fixtures.callback(answering: pending))

        #expect(relaunched.session.state == .signedIn(saved))
    }

    @Test("a callback without a pending request changes nothing")
    func unsolicitedCallback() async throws {
        let harness = SessionHarness(connection: Fixtures.connection())
        let forged = Fixtures.callback(
            answering: PendingAuthorization(
                origin: Fixtures.origin(),
                oauth: Fixtures.oauth(),
                stateBytes: Array(repeating: 9, count: 32),
                verifierBytes: Array(repeating: 9, count: 32),
                createdAt: Fixtures.now
            )
        )
        await harness.session.handle(forged)

        #expect(harness.session.state == .signedOut(Fixtures.connection()))
        #expect(harness.session.notice == .callbackRejected(.noPendingRequest))
        #expect(harness.tokenEndpoint.state.withLock { $0.exchanges.isEmpty })
    }

    @Test("a callback with another state is refused and the real request keeps waiting")
    func forgedState() async throws {
        let harness = SessionHarness()
        await harness.session.connect(to: Fixtures.discovery())
        await wait { harness.browser.isOpen }
        let pending = try #require(harness.secrets.storedPending)
        let forged = URL(
            string:
                "pkg-store://oauth/callback?code=evil&state=other&iss=https%3A%2F%2Fstore.example%2Fapi%2Fauth"
        )!

        await harness.session.handle(forged)

        #expect(harness.session.notice == .callbackRejected(.stateMismatch))
        #expect(harness.secrets.storedPending == pending)
        #expect(harness.browser.isOpen)
        harness.browser.complete(with: Fixtures.callback(answering: pending))
        await wait { harness.sharedItems.current != nil }
        #expect(harness.tokenEndpoint.state.withLock { $0.exchanges.map(\.code) } == ["code-1"])
    }

    @Test("a callback carrying a token is refused")
    func tokenInCallback() async throws {
        let harness = SessionHarness()
        await harness.session.connect(to: Fixtures.discovery())
        await wait { harness.browser.isOpen }
        let pending = try #require(harness.secrets.storedPending)
        let url = URL(
            string: Fixtures.callback(answering: pending).absoluteString + "&access_token=leak"
        )!

        await harness.session.handle(url)

        #expect(harness.session.notice == .callbackRejected(.carriesToken))
        #expect(harness.tokenEndpoint.state.withLock { $0.exchanges.isEmpty })
    }

    @Test("closing the browser deletes the pending request and stays signed out")
    func cancelled() async throws {
        let harness = SessionHarness()
        await harness.session.connect(to: Fixtures.discovery())
        await wait { harness.browser.isOpen }

        harness.browser.fail(with: CancellationError())
        await wait { harness.secrets.storedPending == nil }

        guard case .signedOut = harness.session.state else {
            Issue.record("expected signed out, got \(harness.session.state)")
            return
        }
        #expect(harness.secrets.storedPending == nil)
        #expect(harness.session.notice == nil)
    }

    @Test("a refused token exchange leaves pkg signed out with no tokens")
    func exchangeRefused() async throws {
        let harness = SessionHarness()
        harness.tokenEndpoint.state.withLock { $0.exchangeFailure = .invalidGrant }
        await harness.session.connect(to: Fixtures.discovery())
        await wait { harness.browser.isOpen }
        let pending = try #require(harness.secrets.storedPending)

        await harness.session.handle(Fixtures.callback(answering: pending))

        guard case .signedOut = harness.session.state else {
            Issue.record("expected signed out, got \(harness.session.state)")
            return
        }
        #expect(harness.secrets.allTokens.isEmpty)
        #expect(harness.sharedItems.current == nil)
    }

    @Test("saved tokens sign in at launch without the network")
    func restoresAtLaunch() {
        let harness = SessionHarness(
            connection: Fixtures.connection(),
            tokens: TokenSet(accessToken: "a", refreshToken: "r")
        )
        #expect(harness.session.state == .signedIn(Fixtures.connection()))
        #expect(harness.session.api != nil)
    }
}
