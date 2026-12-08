import Foundation
import StoreDomain
import StoreFeature
import Synchronization

/// Keychain items in memory, keyed like the real keychain: tokens by origin and client
/// installation.
public final class MemorySecrets: SessionSecrets {
    private struct Key: Hashable {
        let origin: StoreOrigin
        let client: String

        init(_ connection: StoreConnection) {
            origin = connection.origin
            client = connection.clientInstallationID
        }
    }

    private let tokenItems = Mutex<[Key: TokenSet]>([:])
    private let pending = Mutex<PendingAuthorization?>(nil)
    /// When set, every write and delete throws.
    public let failing = Mutex(false)

    public init() {}

    public var allTokens: [TokenSet] { tokenItems.withLock { Array($0.values) } }
    public var storedPending: PendingAuthorization? { pending.withLock { $0 } }

    public func tokens(for connection: StoreConnection) throws -> TokenSet? {
        tokenItems.withLock { $0[Key(connection)] }
    }

    public func save(_ tokens: TokenSet, for connection: StoreConnection) throws {
        try check()
        tokenItems.withLock { $0[Key(connection)] = tokens }
    }

    public func deleteTokens(for connection: StoreConnection) throws {
        try check()
        _ = tokenItems.withLock { $0.removeValue(forKey: Key(connection)) }
    }

    public func pendingAuthorization() throws -> PendingAuthorization? {
        pending.withLock { $0 }
    }

    public func save(_ pending: PendingAuthorization) throws {
        try check()
        self.pending.withLock { $0 = pending }
    }

    public func deletePendingAuthorization() throws {
        try check()
        pending.withLock { $0 = nil }
    }

    private func check() throws {
        if failing.withLock({ $0 }) { throw KeychainFailure() }
    }

    public struct KeychainFailure: Error {}
}

/// The shared update item in memory.
public final class MemorySharedItems: SharedUpdateItemStoring {
    private let item: Mutex<SharedUpdateItem?>

    public init(_ item: SharedUpdateItem? = nil) {
        self.item = Mutex(item)
    }

    public var current: SharedUpdateItem? { item.withLock { $0 } }

    public func read() throws -> SharedUpdateItem? { current }

    public func write(_ item: SharedUpdateItem) throws {
        self.item.withLock { $0 = item }
    }

    public func delete() throws {
        item.withLock { $0 = nil }
    }
}

/// The persisted connection record in memory.
public final class MemoryConnections: ConnectionStoring {
    private let connection: Mutex<StoreConnection?>

    public init(_ connection: StoreConnection? = nil) {
        self.connection = Mutex(connection)
    }

    public var saved: StoreConnection? { connection.withLock { $0 } }

    public func load() -> StoreConnection? { saved }

    public func save(_ connection: StoreConnection?) {
        self.connection.withLock { $0 = connection }
    }
}
