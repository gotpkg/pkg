import Foundation

enum LaunchReportPolicy {
    static let minimumInterval: TimeInterval = 24 * 60 * 60

    /// Whether an activation should produce a report: the first activation of each process, a build that differs
    /// from the last delivered report, or 24 hours since that report.
    static func isReportDue(
        isFirstActivationInProcess: Bool,
        runningBuild: RunningBuild,
        lastDelivery: LaunchReportLedger.Delivery?,
        now: Date
    ) -> Bool {
        guard !isFirstActivationInProcess, let lastDelivery else {
            return true
        }
        return lastDelivery.version != runningBuild.version
            || lastDelivery.build != runningBuild.build
            || now.timeIntervalSince(lastDelivery.deliveredAt) >= minimumInterval
    }
}
