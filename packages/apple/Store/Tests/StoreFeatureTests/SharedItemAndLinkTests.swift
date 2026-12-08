import Foundation
import StoreDomain
import StoreFeature
import StoreTestSupport
import Testing

@MainActor
@Suite("The shared update item", .timeLimit(.minutes(1)))
struct SharedItemTests {
    func item(_ host: String, credential: String, expiresIn days: Double = 20) -> SharedUpdateItem {
        SharedUpdateItem(
            origin: Fixtures.origin(host),
            protocolVersion: 1,
            credential: credential,
            expiresAt: Fixtures.now.addingTimeInterval(days * 86_400)
        )
    }

    @Test("a found item from the same store is replaced, then its credential revoked")
    func replacesAndRevokesSameStore() async throws {
        let harness = SessionHarness(sharedItem: item("store.example", credential: "pkgu_old"))
        await harness.signIn()
        let api = try #require(harness.currentAPI)
        await wait { api.arguments(of: .revokeFoundUpdateCredential).count == 1 }

        #expect(harness.sharedItems.current?.credential != "pkgu_old")
        #expect(api.arguments(of: .revokeFoundUpdateCredential) == ["pkgu_old"])
        #expect(harness.session.notice == nil)
        let calls = api.state.withLock { $0.calls.map(\.0) }
        let issued = try #require(calls.firstIndex(of: .issueUpdateCredential))
        let revoked = try #require(calls.firstIndex(of: .revokeFoundUpdateCredential))
        #expect(issued < revoked)
    }

    @Test("a found item from another store is replaced and reported as not revoked")
    func replacesOtherStore() async throws {
        let found = item("old.example", credential: "pkgu_elsewhere", expiresIn: 3)
        let harness = SessionHarness(sharedItem: found)
        await harness.signIn()
        await wait { harness.session.notice != nil }

        #expect(harness.sharedItems.current?.origin == Fixtures.origin())
        #expect(harness.currentAPI?.arguments(of: .revokeFoundUpdateCredential) == [])
        #expect(harness.session.notice == .previousCredentialNotRevoked(expiresAt: found.expiresAt))
    }

    @Test("a revocation the store refuses is reported, and the new item stays")
    func revocationFails() async throws {
        let found = item("store.example", credential: "pkgu_old")
        let harness = SessionHarness(sharedItem: found) { api in
            api.fail(.revokeFoundUpdateCredential, with: .offline)
        }
        await harness.signIn()
        await wait { harness.session.notice != nil }

        #expect(harness.sharedItems.current?.credential.hasPrefix("pkgu_store.example") == true)
        #expect(harness.session.notice == .previousCredentialNotRevoked(expiresAt: found.expiresAt))
    }

    @Test("becoming active renews an item close to expiry, and leaves a fresh one alone")
    func renewal() async throws {
        let connection = Fixtures.connection()
        let tokens = TokenSet(accessToken: "a", refreshToken: "r")
        let fresh = SessionHarness(
            connection: connection,
            tokens: tokens,
            sharedItem: item("store.example", credential: "pkgu_fresh")
        )
        fresh.session.renewSharedItem()
        try await Task.sleep(for: .milliseconds(50))
        #expect(fresh.sharedItems.current?.credential == "pkgu_fresh")

        let expiring = SessionHarness(
            connection: connection,
            tokens: tokens,
            sharedItem: item("store.example", credential: "pkgu_expiring", expiresIn: 2)
        )
        expiring.session.renewSharedItem()
        await wait { expiring.sharedItems.current?.credential != "pkgu_expiring" }
        #expect(
            expiring.sharedItems.current?.expiresAt == Fixtures.now.addingTimeInterval(30 * 86_400)
        )
        #expect(expiring.currentAPI?.arguments(of: .revokeFoundUpdateCredential) == [])
    }

    @Test("a failure to issue the item does not undo the sign-in")
    func issueFails() async throws {
        let harness = SessionHarness { api in api.fail(.issueUpdateCredential, with: .offline) }
        await harness.session.connect(to: Fixtures.discovery())
        await wait { harness.browser.isOpen }
        let pending = try #require(harness.secrets.storedPending)
        harness.browser.complete(with: Fixtures.callback(answering: pending))
        await wait { harness.session.notice != nil }

        guard case .signedIn = harness.session.state else {
            Issue.record("expected signed in, got \(harness.session.state)")
            return
        }
        #expect(harness.session.notice == .sharedItemUnavailable)
    }
}

@MainActor
@Suite("Connection links", .timeLimit(.minutes(1)))
struct ConnectionLinkHandlingTests {
    func link(_ host: String) -> URL {
        URL(string: "pkg-store://connect?origin=https%3A%2F%2F\(host)&protocol=1")!
    }

    @Test("without a connection, a link asks to connect to its store")
    func connect() async {
        let harness = SessionHarness()
        await harness.session.handle(link("store.example"))
        #expect(harness.session.linkRequest == .connect(Fixtures.origin()))
        #expect(harness.session.state == .notConnected)
    }

    @Test("a link for another store never switches by itself")
    func noSilentSwitch() async {
        let connection = Fixtures.connection()
        let harness = SessionHarness(
            connection: connection,
            tokens: TokenSet(accessToken: "a", refreshToken: "r")
        )
        await harness.session.handle(link("other.example"))

        #expect(harness.session.linkRequest == .switchStore(to: Fixtures.origin("other.example")))
        #expect(harness.session.state == .signedIn(connection))
        #expect(harness.connections.saved == connection)
        harness.session.dismissLinkRequest()
        #expect(harness.session.state == .signedIn(connection))
    }

    @Test("a link for the active store asks nothing")
    func sameStore() async {
        let harness = SessionHarness(
            connection: Fixtures.connection(),
            tokens: TokenSet(accessToken: "a", refreshToken: "r")
        )
        await harness.session.handle(link("store.example"))
        #expect(harness.session.linkRequest == nil)
    }

    @Test("a link with a credential or an unsupported protocol is refused")
    func refused() async {
        let harness = SessionHarness()
        await harness.session.handle(
            URL(string: "pkg-store://connect?origin=https%3A%2F%2Fa.example&protocol=1&token=x")!
        )
        #expect(harness.session.notice == .linkRefused(.unexpectedParameter("token")))
        #expect(harness.session.linkRequest == nil)
    }
}

@MainActor
@Suite("Opening notifications")
struct NotificationOpeningTests {
    @Test("a notification opens its app only for the signed-in store it names")
    func matchesActiveStore() async {
        let signedIn = SessionHarness(
            connection: Fixtures.connection(),
            tokens: TokenSet(accessToken: "a", refreshToken: "r")
        )
        let ours = NotificationReference(
            origin: Fixtures.origin(),
            appID: "app-1",
            artifactID: "a1"
        )
        let theirs = NotificationReference(
            origin: Fixtures.origin("old.example"),
            appID: "app-1",
            artifactID: "a1"
        )
        #expect(signedIn.session.appID(for: ours) == "app-1")
        #expect(signedIn.session.appID(for: theirs) == nil)

        let signedOut = SessionHarness(connection: Fixtures.connection())
        #expect(signedOut.session.appID(for: ours) == nil)
    }
}
