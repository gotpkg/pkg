import Foundation
import PkgDomain
import PkgFeature

/// pkg's own keychain items: tokens keyed by server origin (service) and client installation
/// (account), and the one pending authorization. They live in pkg's private group, never in
/// the shared update group.
public struct KeychainSecrets: SessionSecrets {
    static let pendingService = "dev.gotpkg.pkg.pending-authorization"

    private let accessGroup: String?

    /// - Parameter accessGroup: pkg's private group with its team prefix, or `nil` for the
    ///   entitlement's first group.
    public init(accessGroup: String?) {
        self.accessGroup = accessGroup
    }

    public func tokens(for connection: ServerConnection) throws -> TokenSet? {
        try tokenItem(connection).read().map { try JSONDecoder().decode(TokenSet.self, from: $0) }
    }

    public func save(_ tokens: TokenSet, for connection: ServerConnection) throws {
        try tokenItem(connection).write(try JSONEncoder().encode(tokens))
    }

    public func deleteTokens(for connection: ServerConnection) throws {
        try tokenItem(connection).delete()
    }

    public func pendingAuthorization() throws -> PendingAuthorization? {
        try pendingItem.read().map {
            try JSONDecoder().decode(PendingAuthorization.self, from: $0)
        }
    }

    public func save(_ pending: PendingAuthorization) throws {
        try pendingItem.write(try JSONEncoder().encode(pending))
    }

    public func deletePendingAuthorization() throws {
        try pendingItem.delete()
    }

    private func tokenItem(_ connection: ServerConnection) -> KeychainItem {
        KeychainItem(
            service: connection.origin.description,
            account: connection.clientInstallationID,
            accessGroup: accessGroup,
            accessibility: .afterFirstUnlockThisDeviceOnly
        )
    }

    private var pendingItem: KeychainItem {
        KeychainItem(
            service: Self.pendingService,
            account: "pending",
            accessGroup: accessGroup,
            accessibility: .whenUnlockedThisDeviceOnly
        )
    }
}

/// The shared update item in pkg's keychain access group, which apps embedding
/// `PkgAppUpdates` read.
public struct KeychainSharedItems: SharedUpdateItemStoring {
    public static let service = "dev.gotpkg.pkg.updates"
    public static let account = "update-credential"

    private let item: KeychainItem

    /// - Parameter accessGroup: The group with its team prefix, such as
    ///   `ABCDE12345.dev.gotpkg.pkg.updates`.
    public init(accessGroup: String) {
        item = KeychainItem(
            service: Self.service,
            account: Self.account,
            accessGroup: accessGroup,
            accessibility: .afterFirstUnlockThisDeviceOnly
        )
    }

    public func read() throws -> SharedUpdateItem? {
        try item.read().flatMap(SharedUpdateItem.init(decoding:))
    }

    public func write(_ value: SharedUpdateItem) throws {
        try item.write(value.encoded())
    }

    public func delete() throws {
        try item.delete()
    }
}

/// The nonsecret connection record, as JSON in user defaults.
public struct DefaultsConnectionStore: ConnectionStoring {
    /// `UserDefaults` is thread-safe, though not marked `Sendable`.
    nonisolated(unsafe) private let defaults: UserDefaults
    private let key: String

    public init(defaults: UserDefaults = .standard, key: String = "dev.gotpkg.pkg.connection") {
        self.defaults = defaults
        self.key = key
    }

    public func load() -> ServerConnection? {
        defaults.data(forKey: key).flatMap {
            try? JSONDecoder().decode(ServerConnection.self, from: $0)
        }
    }

    public func save(_ connection: ServerConnection?) {
        guard let connection, let data = try? JSONEncoder().encode(connection) else {
            defaults.removeObject(forKey: key)
            return
        }
        defaults.set(data, forKey: key)
    }
}
