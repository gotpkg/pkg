import Foundation

/// Sends launch reports while the app is active, keeping only the newest undelivered report.
@MainActor
final class LaunchReporter {
    private let backoff: ServiceBackoff
    private let clock: any UpdateClock
    private let configuration: UpdateConfiguration
    private var hasBeenActiveInProcess = false
    private let ledger: LaunchReportLedger
    private let operatingSystem: OperatingSystem
    private let service: UpdateService
    private(set) var sending: Task<Void, Never>?

    init(service: UpdateService, defaults: UserDefaults, backoff: ServiceBackoff) {
        self.backoff = backoff
        clock = service.clock
        configuration = service.configuration
        ledger = LaunchReportLedger(defaults: defaults)
        operatingSystem = service.operatingSystem
        self.service = service
    }

    func appBecameActive() {
        guard configuration.reportsLaunches else { return }
        let isDue = LaunchReportPolicy.isReportDue(
            isFirstActivationInProcess: !hasBeenActiveInProcess,
            runningBuild: configuration.runningBuild,
            lastDelivery: ledger.lastDelivery,
            now: clock.now
        )
        hasBeenActiveInProcess = true
        if isDue {
            ledger.pending = makeReport()
        }
        sendPendingReport()
    }

    func sendPendingReport() {
        guard configuration.reportsLaunches, sending == nil, !backoff.isInEffect,
            let report = ledger.pending
        else {
            return
        }
        let service = service
        sending = Task { [weak self] in
            let result = await service.send(report)
            self?.finish(report, result: result)
        }
    }

    func cancel() {
        sending?.cancel()
        sending = nil
    }

    private func finish(_ report: LaunchReport, result: ReportResult) {
        guard !Task.isCancelled else { return }
        sending = nil
        switch result {
        case .delivered:
            ledger.lastDelivery = .init(
                build: report.build,
                deliveredAt: clock.now,
                version: report.version
            )
            clearPending(report)
        case .rejected:
            clearPending(report)
        case .pending(let retryAfter):
            backoff.record(retryAfter: retryAfter)
        case .cancelled:
            break
        }
    }

    private func clearPending(_ report: LaunchReport) {
        if ledger.pending == report {
            ledger.pending = nil
        }
    }

    private func makeReport() -> LaunchReport {
        LaunchReport(
            installationId: ledger.installationID(),
            teamId: configuration.teamIdentifier,
            bundleId: configuration.runningBuild.bundleIdentifier,
            version: configuration.runningBuild.version,
            build: configuration.runningBuild.build,
            osVersion: operatingSystem.version
        )
    }
}
