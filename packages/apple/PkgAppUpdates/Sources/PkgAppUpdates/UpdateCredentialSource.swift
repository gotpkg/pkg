import Foundation

/// A source of pkg's shared update item.
///
/// The SDK reads the item before every request, so a credential pkg renewed or revoked takes effect at once. The
/// default, ``KeychainUpdateCredentialSource``, reads the keychain; supply another source to test without one.
public protocol UpdateCredentialSource: Sendable {
    /// Reads the shared item's raw value from an access group.
    ///
    /// - Parameter accessGroup: The access group from ``UpdateConfiguration/keychainAccessGroup``.
    /// - Returns: The item's value, or why it could not be read. The SDK validates the value itself.
    func sharedItem(accessGroup: String) async -> SharedItemLookup
}

/// The result of reading pkg's shared update item.
public enum SharedItemLookup: Equatable, Sendable {
    /// The item's raw value: JSON with `origin`, `protocolVersion`, `credential`, and `expiresAt`.
    case found(Data)
    /// No item exists; pkg has not connected, or has signed out.
    case notFound
    /// The app lacks the keychain-sharing entitlement for the access group.
    case missingEntitlement
    /// The item exists but could not be read, for example before the device's first unlock.
    case unreadable
}
