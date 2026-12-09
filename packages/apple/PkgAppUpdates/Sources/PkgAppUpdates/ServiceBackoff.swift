import Foundation

/// The time before which the server asked, with `Retry-After`, not to be contacted.
@MainActor
final class ServiceBackoff {
    private let clock: any UpdateClock
    private(set) var notBefore: Date?

    init(clock: any UpdateClock) {
        self.clock = clock
    }

    var isInEffect: Bool {
        notBefore.map { clock.now < $0 } ?? false
    }

    var remaining: Duration {
        guard let notBefore else { return .zero }
        return .seconds(max(0, notBefore.timeIntervalSince(clock.now)))
    }

    func record(_ failure: UpdateFailure) {
        if case .serviceUnavailable(let retryAfter?) = failure {
            notBefore = retryAfter
        }
    }

    func record(retryAfter: Date?) {
        if let retryAfter {
            notBefore = retryAfter
        }
    }
}
