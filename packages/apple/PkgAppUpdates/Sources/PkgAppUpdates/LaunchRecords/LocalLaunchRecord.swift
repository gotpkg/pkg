import Foundation

/// One activation of the app on this device, kept where pkg can read it. It holds no credential.
struct LocalLaunchRecord: Equatable, Sendable {
    let id: UUID
    let origin: URL
    let teamIdentifier: String
    let bundleIdentifier: String
    let version: String
    let build: String
    let launchedAt: Date
    let presenceScheme: String?

    /// The JSON pkg reads: every key present, the identifier in lowercase, the launch time in ISO 8601, and a missing
    /// presence scheme as `null`.
    func encoded() -> Data {
        let values: [String: Any] = [
            "id": id.uuidString.lowercased(),
            "origin": origin.absoluteString,
            "teamIdentifier": teamIdentifier,
            "bundleIdentifier": bundleIdentifier,
            "version": version,
            "build": build,
            "launchedAt": launchedAt.formatted(.iso8601),
            "presenceScheme": presenceScheme ?? NSNull(),
        ]
        // Strings and NSNull are always valid JSON objects.
        return try! JSONSerialization.data(
            withJSONObject: values,
            options: [.sortedKeys, .withoutEscapingSlashes]
        )
    }
}
