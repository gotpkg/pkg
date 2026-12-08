import Foundation
import Security

/// Reads pkg's shared update item from the keychain.
///
/// The item is a generic password with service `dev.gotpkg.store.updates` and account `update-credential`. The
/// source only reads it; pkg alone writes and deletes it.
public struct KeychainUpdateCredentialSource: UpdateCredentialSource {
    /// Creates a keychain source.
    public init() {}

    /// Reads the shared item from the access group.
    public func sharedItem(accessGroup: String) async -> SharedItemLookup {
        let query: [CFString: Any] = [
            kSecClass: kSecClassGenericPassword,
            kSecAttrService: Self.service,
            kSecAttrAccount: Self.account,
            kSecAttrAccessGroup: accessGroup,
            kSecUseDataProtectionKeychain: true,
            kSecMatchLimit: kSecMatchLimitOne,
            kSecReturnData: true,
        ]
        var value: CFTypeRef?
        switch SecItemCopyMatching(query as CFDictionary, &value) {
        case errSecSuccess:
            guard let data = value as? Data else { return .unreadable }
            return .found(data)
        case errSecItemNotFound:
            return .notFound
        case errSecMissingEntitlement:
            return .missingEntitlement
        default:
            return .unreadable
        }
    }
}

extension KeychainUpdateCredentialSource {
    fileprivate static let account = "update-credential"
    fileprivate static let service = "dev.gotpkg.store.updates"
}
