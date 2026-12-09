import Foundation

extension UpdateController {
    /// Requests installation of the offered release and hands its installation URL to iOS.
    ///
    /// The controller first confirms that the release is still the current offer, that its provisioning profile has
    /// not expired, and that this iOS version meets its minimum. Then it asks the server for a fresh grant for exactly
    /// that artifact and hands the returned `itms-services` URL to iOS. When the server refuses because the offer is
    /// no longer current, the controller checks again and returns ``InstallationOutcome/offerChanged``.
    ///
    /// Cancelling the calling task, or the app resigning active, cancels the request until the URL reaches iOS.
    ///
    /// - Returns: How the request ended. ``InstallationOutcome/handedOff`` means iOS accepted the URL, not that the
    ///   release was installed.
    @discardableResult
    public func requestInstallation() async -> InstallationOutcome {
        guard installationTask == nil else { return .inProgress }
        guard isActive else { return .cancelled }
        guard let release = availableRelease else { return .unavailable }
        let task = startInstallation(of: release, preparation: nil)
        return await withTaskCancellationHandler {
            await task.value
        } onCancel: {
            task.cancel()
        }
    }

    /// Opens pkg so it can connect to the server, when ``status`` is ``UpdateStatus/pkgMustConnect(_:)``.
    ///
    /// The controller hands iOS pkg's connection link for the server named by the shared item or
    /// ``UpdateConfiguration/pinnedOrigin``. Pkg then signs in or refreshes the shared credential.
    ///
    /// - Returns: Whether iOS accepted the link; `false` when pkg is not installed or pkg does not need to connect.
    @discardableResult
    public func openPkg() async -> Bool {
        guard case .pkgMustConnect = status else { return false }
        return await installationHandler.open(PkgLink.connect(origin: knownOrigin))
    }

    func beginAutomaticInstallationIfNeeded() {
        guard case .automatic(let preparation) = configuration.installationMode,
            installationTask == nil,
            let release = availableRelease,
            obstacle(to: release, lifecycle: lifecycle) == nil
        else {
            return
        }
        let key = UpdatePromptKey(
            serverOrigin: release.serverOrigin,
            bundleIdentifier: runningBuild.bundleIdentifier,
            artifactID: release.artifactID
        )
        guard !promptStore.hasPrompted(for: key) else { return }
        promptStore.recordPrompt(for: key)
        startInstallation(of: release, preparation: preparation)
    }

    @discardableResult
    private func startInstallation(
        of release: UpdateRelease,
        preparation: InstallationPreparation?
    ) -> Task<InstallationOutcome, Never> {
        let lifecycle = lifecycle
        isRequestingInstallation = true
        let task = Task {
            let outcome = await install(release, preparation: preparation, lifecycle: lifecycle)
            installationTask = nil
            isRequestingInstallation = false
            lastInstallationOutcome = outcome
            return outcome
        }
        installationTask = task
        return task
    }

    private func install(
        _ release: UpdateRelease,
        preparation: InstallationPreparation?,
        lifecycle: Int
    ) async -> InstallationOutcome {
        if let outcome = obstacle(to: release, lifecycle: lifecycle) { return outcome }
        if let preparation {
            do {
                try await preparation()
            } catch {
                return Task.isCancelled || error is CancellationError
                    ? .cancelled : .preparationFailed
            }
            if let outcome = obstacle(to: release, lifecycle: lifecycle) { return outcome }
        }
        let grant = await service.requestGrant(for: release)
        if let outcome = obstacle(to: release, lifecycle: lifecycle) { return outcome }
        switch grant {
        case .granted(let url):
            return await installationHandler.open(url) ? .handedOff : .declinedBySystem
        case .offerStale:
            await checkForUpdates()
            return .offerChanged
        case .unusable(let credentialStatus):
            status = credentialStatus
            return .unavailable
        case .failed(let failure):
            backoff.record(failure)
            return .failed(failure)
        case .cancelled:
            return .cancelled
        }
    }

    /// Why the release cannot be handed to iOS now, or `nil` when it can. Settles ``status`` as unavailable when the
    /// release expired or needs a newer iOS version.
    private func obstacle(to release: UpdateRelease, lifecycle: Int) -> InstallationOutcome? {
        guard !Task.isCancelled, isActive, self.lifecycle == lifecycle else { return .cancelled }
        guard status == .updateAvailable(release) else { return .unavailable }
        if let reason = Eligibility.unavailableReason(
            for: release,
            now: service.clock.now,
            operatingSystem: service.operatingSystem
        ) {
            status = .updateUnavailable(release, reason)
            return .unavailable
        }
        return nil
    }
}
