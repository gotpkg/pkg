import PkgDomain

/// Where a screen's loading stands. A failed load keeps what loaded before.
public enum LoadStatus: Equatable, Sendable {
    case idle
    case loading
    case loaded
    case failed(LoadFailure)
}

public enum LoadFailure: Equatable, Sendable {
    case offline
    /// The server no longer offers what was asked for.
    case notFound
    case sessionEnded
    /// The server's answer didn't match what this version of pkg understands.
    case incompatible
    /// The server refused with this problem code and explanation.
    case refused(code: String, detail: String)
    case failed(String)

    init(_ error: any Error) {
        switch error {
        case ServerAPIError.offline: self = .offline
        case ServerAPIError.sessionEnded: self = .sessionEnded
        case ServerAPIError.unexpectedResponse: self = .incompatible
        case ServerAPIError.problem(let code, let status, let detail):
            self = status == 404 ? .notFound : .refused(code: code, detail: detail)
        default: self = .failed(error.localizedDescription)
        }
    }
}
