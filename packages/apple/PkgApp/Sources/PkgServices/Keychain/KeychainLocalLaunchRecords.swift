import CryptoKit
import Foundation
import PkgDomain
import PkgFeature

/// Reads only the SDK's record for the active origin and logical app identity.
@MainActor
public final class KeychainLocalLaunchRecords: LocalLaunchRecordReading {
    private let accessGroup: String

    public init(accessGroup: String) {
        self.accessGroup = accessGroup
    }

    public func read(origin: ServerOrigin, teamID: String, bundleID: String) -> LocalLaunchRecord? {
        let identity = [origin.description, teamID, bundleID].joined(separator: "\n")
        let digest = SHA256.hash(data: Data(identity.utf8))
        let account = "launch-record-" + digest.map { String(format: "%02x", $0) }.joined()
        let item = KeychainItem(
            service: KeychainSharedItems.service,
            account: account,
            accessGroup: accessGroup,
            accessibility: .afterFirstUnlockThisDeviceOnly
        )
        guard let data = try? item.read(),
            let record = try? JSONDecoder.withLaunchDates.decode(Record.self, from: data),
            record.origin == origin.description,
            record.teamIdentifier == teamID,
            record.bundleIdentifier == bundleID,
            UUID(uuidString: record.id) != nil
        else { return nil }
        return LocalLaunchRecord(
            id: record.id,
            origin: origin,
            teamID: teamID,
            bundleID: bundleID,
            version: record.version,
            build: record.build,
            launchedAt: record.launchedAt,
            presenceScheme: record.presenceScheme
        )
    }

    private struct Record: Decodable {
        let id: String
        let origin: String
        let teamIdentifier: String
        let bundleIdentifier: String
        let version: String
        let build: String
        let launchedAt: Date
        let presenceScheme: String?
    }
}

extension JSONDecoder {
    fileprivate static var withLaunchDates: JSONDecoder {
        let decoder = JSONDecoder()
        decoder.dateDecodingStrategy = .iso8601
        return decoder
    }
}
