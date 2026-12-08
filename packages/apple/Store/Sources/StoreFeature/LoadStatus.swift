import StoreDomain

/// Where a screen's loading stands. A failed load keeps what loaded before.
public enum LoadStatus: Equatable, Sendable {
    case idle
    case loading
    case loaded
    case failed(LoadFailure)
}

public enum LoadFailure: Equatable, Sendable {
    case offline
    /// The store no longer offers what was asked for.
    case notFound
    case sessionEnded
    /// The store refused with this problem code and explanation.
    case refused(code: String, detail: String)
    case failed(String)

    init(_ error: any Error) {
        switch error {
        case StoreAPIError.offline: self = .offline
        case StoreAPIError.sessionEnded: self = .sessionEnded
        case StoreAPIError.problem(let code, let status, let detail):
            self = status == 404 ? .notFound : .refused(code: code, detail: detail)
        default: self = .failed(error.localizedDescription)
        }
    }
}
