import CryptoKit
import Foundation

/// The key that opens a connection's notification details, and the sign-in it belongs to.
public struct NotificationContentKey: Codable, Equatable, Sendable {
    /// 32 random bytes, an AES-256-GCM key the server seals each notification's details with.
    public let key: Data
    public let clientInstallationID: String

    public init(key: Data, clientInstallationID: String) {
        self.key = key
        self.clientInstallationID = clientInstallationID
    }

    public static func random(for clientInstallationID: String) -> NotificationContentKey {
        NotificationContentKey(
            key: SymmetricKey(size: .bits256).withUnsafeBytes { Data($0) },
            clientInstallationID: clientInstallationID
        )
    }
}

/// What a new-build notification announces, which the server seals so that Apple's push service
/// carries only ciphertext.
public struct NotificationDetails: Decodable, Equatable, Sendable {
    public let name: String
    public let version: String
    public let build: String
    /// The release notes' first line, when there are notes.
    public let notes: String?

    /// "Boxie 2.4 (418)".
    public var title: String { "\(name) \(version) (\(build))" }
    public var body: String { notes ?? "A new build is available." }

    /// Opens the `sealed` details of a notification's `pkg` dictionary with `key`: AES-256-GCM
    /// over the nonce, ciphertext and tag, bound to the dictionary's `origin`, `app` and
    /// `artifact`. Returns `nil` when there are none or they do not open.
    public init?(userInfo: [AnyHashable: Any], key: Data) {
        guard let pkg = userInfo["pkg"] as? [String: Any],
            let origin = pkg["origin"] as? String,
            let app = pkg["app"] as? String,
            let artifact = pkg["artifact"] as? String,
            let sealed = (pkg["sealed"] as? String).flatMap({ Data(base64Encoded: $0) }),
            let box = try? AES.GCM.SealedBox(combined: sealed),
            let opened = try? AES.GCM.open(
                box,
                using: SymmetricKey(data: key),
                authenticating: Data([origin, app, artifact].joined(separator: "\n").utf8)
            ),
            let details = try? JSONDecoder().decode(NotificationDetails.self, from: opened)
        else { return nil }
        self = details
    }
}
