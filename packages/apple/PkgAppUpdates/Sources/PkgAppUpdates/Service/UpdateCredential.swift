import Foundation

/// A usable shared update credential and the server it belongs to.
struct UpdateCredential: Sendable {
    let origin: ServerOrigin
    let secret: String
}

/// Either a usable credential or the status that explains why there is none.
enum CredentialResolution: Sendable {
    case usable(UpdateCredential)
    case unusable(UpdateStatus, knownOrigin: ServerOrigin?)
}

enum SharedUpdateItem {
    static func resolve(_ lookup: SharedItemLookup, pinnedOrigin: ServerOrigin?, now: Date)
        -> CredentialResolution
    {
        switch lookup {
        case .missingEntitlement:
            return .unusable(.keychainEntitlementMissing, knownOrigin: pinnedOrigin)
        case .notFound:
            return .unusable(.pkgMustConnect(.credentialMissing), knownOrigin: pinnedOrigin)
        case .unreadable:
            return .unusable(.credentialUnreadable, knownOrigin: pinnedOrigin)
        case .found(let value):
            return resolve(value, pinnedOrigin: pinnedOrigin, now: now)
        }
    }

    private static func resolve(_ value: Data, pinnedOrigin: ServerOrigin?, now: Date)
        -> CredentialResolution
    {
        guard let item = try? Item(parsing: value) else {
            return .unusable(.credentialUnreadable, knownOrigin: pinnedOrigin)
        }
        if let pinnedOrigin, pinnedOrigin != item.origin {
            return .unusable(
                .originMismatch(expected: pinnedOrigin.url, actual: item.origin.url),
                knownOrigin: pinnedOrigin
            )
        }
        guard item.expiresAt > now else {
            return .unusable(.pkgMustConnect(.credentialExpired), knownOrigin: item.origin)
        }
        return .usable(UpdateCredential(origin: item.origin, secret: item.secret))
    }
}

extension SharedUpdateItem {
    private struct Item {
        let expiresAt: Date
        let origin: ServerOrigin
        let secret: String

        init(parsing value: Data) throws(JSONFields.Mismatch) {
            let fields = try JSONFields(parsing: value)
            guard let origin = ServerOrigin(string: try fields.string("origin")) else {
                throw JSONFields.Mismatch()
            }
            _ = try fields.positiveInteger("protocolVersion")
            let secret = try fields.string("credential")
            guard !secret.isEmpty,
                secret.unicodeScalars.allSatisfy({ (0x21...0x7E).contains($0.value) })
            else {
                throw JSONFields.Mismatch()
            }
            expiresAt = try fields.date("expiresAt")
            self.origin = origin
            self.secret = secret
        }
    }
}
