import Foundation

/// How the server answered a request that reached it.
enum ServiceReply: Sendable {
    case success(Data)
    case refused(statusCode: Int, problemCode: String?)
    case unavailable(retryAfter: Date?)
}

/// Why a request produced no reply.
enum ServiceTransportError: Error, Equatable {
    case cancelled
    case failed(UpdateFailure)
}

enum ProblemCode {
    static let credentialExpired = "update.credential-expired"
    static let credentialMissing = "update.credential-missing"
    static let credentialRevoked = "update.credential-revoked"
    static let offerStale = "update.offer-stale"
    static let teamMismatch = "update.team-mismatch"

    /// The status a problem code describes when it concerns the shared credential or the app's team.
    static func credentialStatus(for code: String?) -> UpdateStatus? {
        switch code {
        case credentialMissing: .pkgMustConnect(.credentialMissing)
        case credentialExpired: .pkgMustConnect(.credentialExpired)
        case credentialRevoked: .pkgMustConnect(.credentialRevoked)
        case teamMismatch: .teamMismatch
        default: nil
        }
    }

    static func parse(_ body: Data) -> String? {
        try? JSONFields(parsing: body).string("code")
    }
}
