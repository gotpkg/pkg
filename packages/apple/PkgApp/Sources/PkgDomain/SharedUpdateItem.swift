import Foundation

/// The value of the shared keychain item that apps embedding `PkgAppUpdates` read: the server,
/// the update protocol version, the opaque update credential and its expiry.
public struct SharedUpdateItem: Equatable, Sendable {
    /// Renew a credential that expires sooner than this.
    public static let renewalWindow: TimeInterval = 7 * 24 * 60 * 60

    public let origin: ServerOrigin
    public let protocolVersion: Int
    public let credential: String
    public let expiresAt: Date

    public init(origin: ServerOrigin, protocolVersion: Int, credential: String, expiresAt: Date) {
        self.origin = origin
        self.protocolVersion = protocolVersion
        self.credential = credential
        self.expiresAt = expiresAt
    }

    /// Whether pkg, signed in to `origin`, should replace this item with a fresh credential.
    public func needsRenewal(signedInTo origin: ServerOrigin, at now: Date) -> Bool {
        self.origin != origin || expiresAt.timeIntervalSince(now) < Self.renewalWindow
    }

    /// `{"origin", "protocolVersion", "credential", "expiresAt"}` as UTF-8 JSON, the expiry in
    /// RFC 3339 UTC with milliseconds like the server's own timestamps.
    public func encoded() -> Data {
        let fields: [String: Any] = [
            "origin": origin.description,
            "protocolVersion": protocolVersion,
            "credential": credential,
            "expiresAt": expiresAt.formatted(Self.timestamp),
        ]
        // A dictionary of strings and an integer always serializes.
        return try! JSONSerialization.data(withJSONObject: fields, options: [.sortedKeys])
    }

    /// The item a previous pkg wrote, or `nil` when `data` is not one.
    public init?(decoding data: Data) {
        guard let fields = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
            let origin = (fields["origin"] as? String).flatMap({ try? ServerOrigin($0) }),
            let protocolVersion = fields["protocolVersion"] as? Int,
            let credential = fields["credential"] as? String, !credential.isEmpty,
            let expiresAt = (fields["expiresAt"] as? String).flatMap(Self.date)
        else { return nil }
        self.init(
            origin: origin,
            protocolVersion: protocolVersion,
            credential: credential,
            expiresAt: expiresAt
        )
    }

    private static let timestamp = Date.ISO8601FormatStyle(includingFractionalSeconds: true)

    private static func date(_ text: String) -> Date? {
        (try? timestamp.parse(text)) ?? (try? Date.ISO8601FormatStyle().parse(text))
    }
}
