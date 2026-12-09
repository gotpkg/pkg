import Foundation
import PkgDomain
import PkgFeature
import Synchronization

/// Keychain items in memory, keyed like the real keychain: tokens by origin and client
/// installation.
public final class MemorySecrets: SessionSecrets {
    private struct Key: Hashable {
        let origin: ServerOrigin
        let client: String

        init(_ connection: ServerConnection) {
            origin = connection.origin
            client = connection.clientInstallationID
        }
    }

    private let tokenItems = Mutex<[Key: TokenSet]>([:])
    private let contentKeys = Mutex<[ServerOrigin: NotificationContentKey]>([:])
    private let pending = Mutex<PendingAuthorization?>(nil)
    /// When set, every write and delete throws.
    public let failing = Mutex(false)

    public init() {}

    public var allTokens: [TokenSet] { tokenItems.withLock { Array($0.values) } }
    public var storedPending: PendingAuthorization? { pending.withLock { $0 } }

    public func tokens(for connection: ServerConnection) throws -> TokenSet? {
        tokenItems.withLock { $0[Key(connection)] }
    }

    public func save(_ tokens: TokenSet, for connection: ServerConnection) throws {
        try check()
        tokenItems.withLock { $0[Key(connection)] = tokens }
    }

    public func deleteTokens(for connection: ServerConnection) throws {
        try check()
        _ = tokenItems.withLock { $0.removeValue(forKey: Key(connection)) }
    }

    public func notificationContentKey(for origin: ServerOrigin) throws -> NotificationContentKey? {
        contentKeys.withLock { $0[origin] }
    }

    public func save(_ key: NotificationContentKey, for origin: ServerOrigin) throws {
        try check()
        contentKeys.withLock { $0[origin] = key }
    }

    public func deleteNotificationContentKey(for origin: ServerOrigin) throws {
        try check()
        _ = contentKeys.withLock { $0.removeValue(forKey: origin) }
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
    private let connection: Mutex<ServerConnection?>

    public init(_ connection: ServerConnection? = nil) {
        self.connection = Mutex(connection)
    }

    public var saved: ServerConnection? { connection.withLock { $0 } }

    public func load() -> ServerConnection? { saved }

    public func save(_ connection: ServerConnection?) {
        self.connection.withLock { $0 = connection }
    }
}
