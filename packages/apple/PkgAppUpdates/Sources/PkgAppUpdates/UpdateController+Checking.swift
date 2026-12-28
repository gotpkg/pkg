import Foundation

extension UpdateController {
    /// Checks the server now and returns after the result is applied to ``status``.
    ///
    /// Concurrent checks share one request. While the app is inactive, or before the time the server gave in
    /// `Retry-After`, this method returns without contacting the server. Cancelling the calling task stops its wait at
    /// once; the shared request is cancelled and its result discarded when nothing else waits for it.
    public func checkForUpdates() async {
        guard isActive, !backoff.isInEffect, !Task.isCancelled else { return }
        let operation = checkOperation ?? startCheck()
        let waiter = UUID()
        await withTaskCancellationHandler {
            await withCheckedContinuation { continuation in
                operation.waiters[waiter] = continuation
            }
        } onCancel: {
            Task { @MainActor [weak self] in
                self?.stopWaiting(waiter, for: operation)
            }
        }
    }

    func startPolling() {
        let lifecycle = lifecycle
        let clock = service.clock
        pollingTask = Task { [weak self] in
            await self?.recordLaunch()
            while let delay = await self?.pollOnce(lifecycle: lifecycle) {
                do {
                    try await clock.sleep(for: delay)
                } catch {
                    return
                }
            }
        }
    }

    func cancelCheck() {
        guard let operation = checkOperation else { return }
        checkOperation = nil
        isChecking = false
        operation.task?.cancel()
        operation.resumeWaiters()
    }

    private func pollOnce(lifecycle: Int) async -> Duration? {
        guard isActive, self.lifecycle == lifecycle else { return nil }
        await checkForUpdates()
        guard isActive, self.lifecycle == lifecycle, !Task.isCancelled else { return nil }
        launchReporter.sendPendingReport()
        return max(configuration.checkInterval, backoff.remaining)
    }

    private func startCheck() -> CheckOperation {
        let operation = CheckOperation()
        let service = service
        checkOperation = operation
        isChecking = true
        operation.task = Task { [weak self] in
            let result = await service.check()
            self?.finish(operation, with: result)
        }
        return operation
    }

    private func finish(_ operation: CheckOperation, with result: CheckResult?) {
        guard checkOperation === operation else { return }
        checkOperation = nil
        isChecking = false
        if let result {
            apply(result)
        }
        operation.resumeWaiters()
    }

    private func stopWaiting(_ waiter: UUID, for operation: CheckOperation) {
        guard let continuation = operation.waiters.removeValue(forKey: waiter) else { return }
        continuation.resume()
        if operation.waiters.isEmpty, checkOperation === operation {
            cancelCheck()
        }
    }

    private func apply(_ result: CheckResult) {
        knownOrigin = result.knownOrigin
        if let runningBuildWithdrawn = result.runningBuildWithdrawn {
            isRunningBuildWithdrawn = runningBuildWithdrawn
        }
        if case .failed(let failure) = result.status {
            backoff.record(failure)
        }
        status = result.status
        beginAutomaticInstallationIfNeeded()
    }
}

/// One shared request and the callers waiting for it.
@MainActor
final class CheckOperation {
    var task: Task<Void, Never>?
    var waiters: [UUID: CheckedContinuation<Void, Never>] = [:]

    func resumeWaiters() {
        let continuations = waiters.values
        waiters.removeAll()
        for continuation in continuations {
            continuation.resume()
        }
    }
}
