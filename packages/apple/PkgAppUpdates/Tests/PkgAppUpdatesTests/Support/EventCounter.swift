import Foundation

struct WaitTimedOut: Error {}

/// Counts events from any thread and lets tests await a count, failing after a bounded time.
final class EventCounter: @unchecked Sendable {
    private struct Waiter {
        let continuation: CheckedContinuation<Void, any Error>
        let id: UUID
        let target: Int
    }

    private let lock = NSLock()
    private var total = 0
    private var waiters: [Waiter] = []

    var count: Int {
        lock.withLock { total }
    }

    func increment() {
        let ready = lock.withLock {
            total += 1
            let ready = waiters.filter { $0.target <= total }
            waiters.removeAll { $0.target <= total }
            return ready
        }
        for waiter in ready {
            waiter.continuation.resume()
        }
    }

    /// Returns once at least `target` events happened; throws ``WaitTimedOut`` after `timeout`.
    func wait(untilAtLeast target: Int, timeout: Duration = .seconds(5)) async throws {
        try await withThrowingTaskGroup(of: Void.self) { group in
            group.addTask { try await self.register(target) }
            group.addTask {
                try await Task.sleep(for: timeout)
                throw WaitTimedOut()
            }
            defer { group.cancelAll() }
            try await group.next()
        }
    }

    private func register(_ target: Int) async throws {
        let id = UUID()
        try await withTaskCancellationHandler {
            try await withCheckedThrowingContinuation {
                (continuation: CheckedContinuation<Void, any Error>) in
                let isReady = lock.withLock {
                    guard total < target else { return true }
                    waiters.append(Waiter(continuation: continuation, id: id, target: target))
                    return false
                }
                if isReady {
                    continuation.resume()
                }
            }
        } onCancel: {
            let cancelled = lock.withLock {
                let cancelled = waiters.first { $0.id == id }
                waiters.removeAll { $0.id == id }
                return cancelled
            }
            cancelled?.continuation.resume(throwing: CancellationError())
        }
    }
}
