import Foundation

@testable import PkgAppUpdates

/// A clock whose time moves only when a test advances it.
final class ManualClock: UpdateClock, @unchecked Sendable {
    private struct Sleeper {
        let continuation: CheckedContinuation<Void, any Error>
        let deadline: Date
        let id: UUID
    }

    /// Counts every sleep that started, so tests can wait for the controller to finish a polling round.
    let sleepsStarted = EventCounter()

    private let lock = NSLock()
    private var current: Date
    private var sleepers: [Sleeper] = []

    init(now: Date = Date(timeIntervalSince1970: 1_800_000_000)) {
        current = now
    }

    var now: Date {
        lock.withLock { current }
    }

    var pendingSleepCount: Int {
        lock.withLock { sleepers.count }
    }

    func advance(by duration: Duration) {
        let due = lock.withLock {
            current = current.addingTimeInterval(duration.timeInterval)
            let due = sleepers.filter { $0.deadline <= current }
            sleepers.removeAll { $0.deadline <= current }
            return due
        }
        for sleeper in due {
            sleeper.continuation.resume()
        }
    }

    func sleep(for duration: Duration) async throws {
        let id = UUID()
        try await withTaskCancellationHandler {
            try await withCheckedThrowingContinuation {
                (continuation: CheckedContinuation<Void, any Error>) in
                let isCancelled = lock.withLock {
                    guard !Task.isCancelled else { return true }
                    sleepers.append(
                        Sleeper(
                            continuation: continuation,
                            deadline: current.addingTimeInterval(duration.timeInterval),
                            id: id
                        )
                    )
                    return false
                }
                if isCancelled {
                    continuation.resume(throwing: CancellationError())
                } else {
                    sleepsStarted.increment()
                }
            }
        } onCancel: {
            let cancelled = lock.withLock {
                let cancelled = sleepers.first { $0.id == id }
                sleepers.removeAll { $0.id == id }
                return cancelled
            }
            cancelled?.continuation.resume(throwing: CancellationError())
        }
    }
}

extension Duration {
    var timeInterval: TimeInterval {
        let (seconds, attoseconds) = components
        return TimeInterval(seconds) + TimeInterval(attoseconds) / 1e18
    }
}
