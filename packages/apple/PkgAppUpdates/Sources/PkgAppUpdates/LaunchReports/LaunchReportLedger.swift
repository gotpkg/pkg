import Foundation

/// The launch-report state kept in the app's own defaults: the installation ID, the last delivered report, and the
/// one pending report.
@MainActor
struct LaunchReportLedger {
    struct Delivery: Codable, Equatable {
        let build: String
        let deliveredAt: Date
        let version: String
    }

    let defaults: UserDefaults

    /// The random installation ID, created on first use. Defaults live in the app's container, so deleting the app
    /// discards it.
    func installationID() -> String {
        if let existing = defaults.string(forKey: Self.installationIDKey) {
            return existing
        }
        let created = UUID().uuidString
        defaults.set(created, forKey: Self.installationIDKey)
        return created
    }

    var lastDelivery: Delivery? {
        get { decoded(Delivery.self, forKey: Self.lastDeliveryKey) }
        nonmutating set { encode(newValue, forKey: Self.lastDeliveryKey) }
    }

    var pending: LaunchReport? {
        get { decoded(LaunchReport.self, forKey: Self.pendingKey) }
        nonmutating set { encode(newValue, forKey: Self.pendingKey) }
    }

    private func decoded<Value: Decodable>(_ type: Value.Type, forKey key: String) -> Value? {
        defaults.data(forKey: key).flatMap { try? PropertyListDecoder().decode(type, from: $0) }
    }

    private func encode(_ value: (some Encodable)?, forKey key: String) {
        guard let value else {
            defaults.removeObject(forKey: key)
            return
        }
        defaults.set(try? PropertyListEncoder().encode(value), forKey: key)
    }
}

extension LaunchReportLedger {
    fileprivate static let installationIDKey = "dev.gotpkg.PkgAppUpdates.installationID"
    fileprivate static let lastDeliveryKey = "dev.gotpkg.PkgAppUpdates.lastLaunchReport"
    fileprivate static let pendingKey = "dev.gotpkg.PkgAppUpdates.pendingLaunchReport"
}
