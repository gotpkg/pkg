import Foundation

@testable import PkgAppUpdates

/// A controller wired to test doubles. Each harness owns a private defaults database standing in for the app's
/// container; ``relaunch()`` creates a new controller over the same container, as a new process would.
@MainActor
final class Harness {
    let activity = StubActivity()
    let clock = ManualClock()
    let configuration: UpdateConfiguration
    let credentials = StubCredentialSource(Fixtures.sharedItem())
    let handler = RecordingInstallationHandler()
    let launchRecords = RecordingLaunchRecordStore()
    let loader = StubLoader()
    let promptStore: UserDefaultsUpdatePromptStore
    let suite: DefaultsSuite
    let operatingSystem: OperatingSystem
    private(set) var controller: UpdateController

    init(
        installationMode: InstallationMode = .manual,
        reportsLaunches: Bool = false,
        pinnedOrigin: URL? = nil,
        runningBuild: RunningBuild = Fixtures.runningBuild(),
        bundle: Bundle? = nil,
        operatingSystemVersion: OperatingSystemVersion = .init(
            majorVersion: 17,
            minorVersion: 0,
            patchVersion: 0
        ),
        suite: DefaultsSuite = DefaultsSuite()
    ) {
        if let bundle {
            configuration = try! UpdateConfiguration(
                keychainAccessGroup: Fixtures.accessGroup,
                pinnedOrigin: pinnedOrigin,
                installationMode: installationMode,
                reportsLaunches: reportsLaunches,
                bundle: bundle
            )
        } else {
            configuration = try! UpdateConfiguration(
                keychainAccessGroup: Fixtures.accessGroup,
                pinnedOrigin: pinnedOrigin,
                checkInterval: UpdateConfiguration.defaultCheckInterval,
                installationMode: installationMode,
                reportsLaunches: reportsLaunches,
                runningBuild: runningBuild
            )
        }
        self.suite = suite
        operatingSystem = OperatingSystem(operatingSystemVersion)
        promptStore = UserDefaultsUpdatePromptStore(defaults: suite.defaults)
        controller = Self.makeController(
            configuration: configuration,
            credentials: credentials,
            loader: loader,
            handler: handler,
            launchRecords: launchRecords,
            promptStore: promptStore,
            clock: clock,
            activity: activity,
            suite: suite,
            operatingSystem: operatingSystem
        )
    }

    /// Replaces the controller with a new one over the same app container, as a relaunch would.
    func relaunch() {
        activity.set(active: false)
        controller = Self.makeController(
            configuration: configuration,
            credentials: credentials,
            loader: loader,
            handler: handler,
            launchRecords: launchRecords,
            promptStore: promptStore,
            clock: clock,
            activity: activity,
            suite: suite,
            operatingSystem: operatingSystem
        )
    }

    /// Activates the app and waits until the first polling round has applied its check.
    func activate() async throws {
        let sleeps = clock.sleepsStarted.count
        activity.set(active: true)
        try await clock.sleepsStarted.wait(untilAtLeast: sleeps + 1)
    }

    /// Advances the clock past the check interval and waits for that polling round to finish.
    func advanceToNextPoll(by duration: Duration = UpdateConfiguration.defaultCheckInterval)
        async throws
    {
        let sleeps = clock.sleepsStarted.count
        clock.advance(by: duration)
        try await clock.sleepsStarted.wait(untilAtLeast: sleeps + 1)
    }

    /// Waits until a condition without an event of its own holds, failing after a bounded time.
    func waitUntil(_ condition: () -> Bool) async throws {
        let deadline = ContinuousClock.now + .seconds(5)
        while !condition() {
            guard ContinuousClock.now < deadline else { throw WaitTimedOut() }
            try await Task.sleep(for: .milliseconds(1))
        }
    }

    /// The number of callers and polling rounds waiting for the check in progress.
    var checkWaiterCount: Int {
        controller.checkOperation?.waiters.count ?? 0
    }

    /// Waits for the installation request in progress, if any, and returns the latest outcome.
    func settleInstallation() async -> InstallationOutcome? {
        if let task = controller.installationTask {
            return await task.value
        }
        return controller.lastInstallationOutcome
    }

    /// Waits for the launch report being sent, if any.
    func settleLaunchReport() async {
        await controller.launchReporter.sending?.value
    }

    private static func makeController(
        configuration: UpdateConfiguration,
        credentials: StubCredentialSource,
        loader: StubLoader,
        handler: RecordingInstallationHandler,
        launchRecords: RecordingLaunchRecordStore,
        promptStore: UserDefaultsUpdatePromptStore,
        clock: ManualClock,
        activity: StubActivity,
        suite: DefaultsSuite,
        operatingSystem: OperatingSystem
    ) -> UpdateController {
        UpdateController(
            configuration: configuration,
            credentialSource: credentials,
            loader: loader,
            installationHandler: handler,
            promptStore: promptStore,
            clock: clock,
            activityObserver: activity,
            defaults: suite.defaults,
            operatingSystem: operatingSystem,
            launchRecordStore: launchRecords
        )
    }
}
