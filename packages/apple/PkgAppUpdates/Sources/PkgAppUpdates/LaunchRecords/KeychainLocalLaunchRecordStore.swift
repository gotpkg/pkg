import Foundation
import Security

/// Writes local launch records as generic passwords in pkg's shared access group, on this device only and never
/// synchronized.
///
/// Each item's account is `launch-record-` followed by the lowercase hexadecimal SHA-256 of the origin, team, and
/// bundle identifier joined by newlines, so each server and app identity has one item.
struct KeychainLocalLaunchRecordStore: LocalLaunchRecordStoring {
    func write(_ record: LocalLaunchRecord, accessGroup: String) async {
        let query = Self.query(for: record, accessGroup: accessGroup)
        let changes = Self.changes(for: record)
        // A record is best effort: a device that is still locked or an app without the access group keeps no record.
        if SecItemUpdate(query as CFDictionary, changes as CFDictionary) == errSecItemNotFound {
            _ = SecItemAdd(query.merging(changes) { $1 } as CFDictionary, nil)
        }
    }

    static func attributes(for record: LocalLaunchRecord, accessGroup: String) -> [CFString: Any] {
        query(for: record, accessGroup: accessGroup).merging(changes(for: record)) { $1 }
    }

    private static func query(for record: LocalLaunchRecord, accessGroup: String) -> [CFString: Any]
    {
        [
            kSecClass: kSecClassGenericPassword,
            kSecAttrService: KeychainUpdateCredentialSource.service,
            kSecAttrAccount: account(for: record),
            kSecAttrAccessGroup: accessGroup,
            kSecAttrSynchronizable: false,
            kSecUseDataProtectionKeychain: true,
        ]
    }

    private static func changes(for record: LocalLaunchRecord) -> [CFString: Any] {
        [
            kSecAttrAccessible: kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly,
            kSecValueData: record.encoded(),
        ]
    }

    private static func account(for record: LocalLaunchRecord) -> String {
        let identity = [
            record.origin.absoluteString, record.teamIdentifier, record.bundleIdentifier,
        ]
        return "launch-record-" + SHA256Digest.hex(of: identity.joined(separator: "\n"))
    }
}
