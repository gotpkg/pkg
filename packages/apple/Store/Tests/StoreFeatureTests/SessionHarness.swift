import Foundation
import StoreDomain
import StoreFeature
import StoreTestSupport
import Synchronization

/// A session over in-memory services, with numbered client installation IDs.
@MainActor
struct SessionHarness {
    let connections: MemoryConnections
    let secrets = MemorySecrets()
    let sharedItems: MemorySharedItems
    let tokenEndpoint = FakeTokenEndpoint()
    let apis: FakeAPIFactory
    let browser = FakeWebAuthentication()
    let session: StoreSession

    init(
        connection: StoreConnection? = nil,
        tokens: TokenSet? = nil,
        sharedItem: SharedUpdateItem? = nil,
        configureAPI: @escaping @Sendable (FakeStoreAPI) -> Void = { _ in }
    ) {
        connections = MemoryConnections(connection)
        sharedItems = MemorySharedItems(sharedItem)
        apis = FakeAPIFactory(configure: configureAPI)
        if let connection, let tokens { try! secrets.save(tokens, for: connection) }
        let counter = Mutex(0)
        session = StoreSession(
            services: SessionServices(
                connections: connections,
                secrets: secrets,
                sharedItems: sharedItems,
                tokenEndpoint: tokenEndpoint,
                apiFactory: apis,
                now: { Fixtures.now },
                newClientInstallationID: {
                    counter.withLock {
                        $0 += 1
                        return "generated-\($0)"
                    }
                }
            ),
            webAuthentication: browser
        )
    }

    /// Signs in to `host` from scratch through the browser, and waits for the shared item.
    func signIn(to host: String = "store.example") async {
        await session.connect(to: Fixtures.discovery(host))
        await wait { browser.isOpen }
        guard let pending = secrets.storedPending else { return }
        browser.complete(with: Fixtures.callback(answering: pending))
        await wait { sharedItems.current?.credential.hasPrefix("pkgu_\(host)_") == true }
    }

    var currentAPI: FakeStoreAPI? { apis.last?.api }
}
