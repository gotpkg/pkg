import Foundation

/// The SDK's source of the current time and of delays.
///
/// The SDK compares ``now`` with expiry times, `Retry-After` deadlines, and launch-report dates, and waits with
/// ``sleep(for:)`` between checks. Supply a controllable clock to test timing without waiting.
public protocol UpdateClock: Sendable {
    /// The current time.
    var now: Date { get }

    /// Suspends for a duration.
    ///
    /// - Throws: `CancellationError` when the calling task is cancelled.
    func sleep(for duration: Duration) async throws
}

/// The system clock.
public struct SystemUpdateClock: UpdateClock {
    /// Creates the system clock.
    public init() {}

    /// The current date and time.
    public var now: Date {
        Date()
    }

    /// Sleeps with `Task.sleep(for:)`.
    public func sleep(for duration: Duration) async throws {
        try await Task.sleep(for: duration)
    }
}
