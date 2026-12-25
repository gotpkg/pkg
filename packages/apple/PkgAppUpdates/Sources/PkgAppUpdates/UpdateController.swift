import Foundation
import Observation

/// Checks a pkg server for newer builds of the running app, requests their installation, and reports launches.
///
/// Keep one controller for the life of the app. It starts following the app's activity when it is created: it checks
/// when the app becomes active and every ``UpdateConfiguration/checkInterval`` while it stays active, and it cancels
/// its network work when the app resigns active. Read ``status`` and the other properties from SwiftUI views
/// directly, or use ``observe(_:)`` from UIKit.
///
/// All members are isolated to the main actor.
@MainActor
@Observable
public final class UpdateController {
    /// The latest settled result of checking for updates.
    ///
    /// It keeps its value while a newer check runs; see ``isChecking``.
    public internal(set) var status: UpdateStatus = .notChecked

    /// Whether a check is in progress.
    public internal(set) var isChecking = false

    /// Whether an installation request is in progress, from the eligibility recheck through the handoff to iOS.
    public internal(set) var isRequestingInstallation = false

    /// Whether the server's most recent answer said the running build has been withdrawn; `false` until the server
    /// answers.
    ///
    /// A withdrawn build keeps running. The SDK only reports it; it never forces an update.
    public internal(set) var isRunningBuildWithdrawn = false

    /// The outcome of the most recent installation request, manual or automatic.
    public internal(set) var lastInstallationOutcome: InstallationOutcome?

    /// The running build's bundle identifier, version, build, and provisioning expiry.
    public let runningBuild: RunningBuild

    private(set) var isActive = false

    let activityObserver: any AppActivityObserving
    let backoff: ServiceBackoff
    @ObservationIgnored var checkOperation: CheckOperation?
    let configuration: UpdateConfiguration
    let installationHandler: any InstallationHandling
    @ObservationIgnored var installationTask: Task<InstallationOutcome, Never>?
    @ObservationIgnored var knownOrigin: ServerOrigin?
    let launchRecordStore: any LocalLaunchRecordStoring
    let launchReporter: LaunchReporter
    @ObservationIgnored var lifecycle = 0
    @ObservationIgnored var pollingTask: Task<Void, Never>?
    let promptStore: any UpdatePromptStoring
    let service: UpdateService

    /// Creates a controller and starts following the app's activity.
    ///
    /// Every parameter after `configuration` replaces a system boundary, for tests or previews. The defaults read
    /// the keychain, use `URLSession`, open URLs with `UIApplication`, record prompts in `UserDefaults.standard`,
    /// use the system clock, and follow `UIApplication`'s activity notifications. The controller always writes local
    /// launch records to the keychain.
    ///
    /// - Parameters:
    ///   - configuration: The validated settings.
    ///   - credentialSource: Reads pkg's shared update item.
    ///   - loader: Sends update-protocol requests.
    ///   - installationHandler: Hands installation URLs and the pkg connection link to iOS.
    ///   - promptStore: Remembers the releases prompted for automatically.
    ///   - clock: Supplies the current time and the delays between checks.
    ///   - activityObserver: Reports whether the app is active. The controller retains it.
    public convenience init(
        configuration: UpdateConfiguration,
        credentialSource: any UpdateCredentialSource = KeychainUpdateCredentialSource(),
        loader: any UpdateServiceLoading = URLSessionUpdateServiceLoader(),
        installationHandler: any InstallationHandling = ApplicationInstallationHandler(),
        promptStore: any UpdatePromptStoring = UserDefaultsUpdatePromptStore(),
        clock: any UpdateClock = SystemUpdateClock(),
        activityObserver: any AppActivityObserving = ApplicationActivityObserver()
    ) {
        self.init(
            configuration: configuration,
            credentialSource: credentialSource,
            loader: loader,
            installationHandler: installationHandler,
            promptStore: promptStore,
            clock: clock,
            activityObserver: activityObserver,
            defaults: .standard,
            operatingSystem: OperatingSystem(ProcessInfo.processInfo.operatingSystemVersion),
            launchRecordStore: KeychainLocalLaunchRecordStore()
        )
    }

    init(
        configuration: UpdateConfiguration,
        credentialSource: any UpdateCredentialSource,
        loader: any UpdateServiceLoading,
        installationHandler: any InstallationHandling,
        promptStore: any UpdatePromptStoring,
        clock: any UpdateClock,
        activityObserver: any AppActivityObserving,
        defaults: UserDefaults,
        operatingSystem: OperatingSystem,
        launchRecordStore: any LocalLaunchRecordStoring
    ) {
        let backoff = ServiceBackoff(clock: clock)
        let service = UpdateService(
            clock: clock,
            configuration: configuration,
            credentialSource: credentialSource,
            loader: loader,
            operatingSystem: operatingSystem
        )
        self.activityObserver = activityObserver
        self.backoff = backoff
        self.configuration = configuration
        self.installationHandler = installationHandler
        self.launchRecordStore = launchRecordStore
        self.launchReporter = LaunchReporter(service: service, defaults: defaults, backoff: backoff)
        self.promptStore = promptStore
        self.runningBuild = configuration.runningBuild
        self.service = service
        activityObserver.observeActivity { [weak self] isActive in
            self?.setActive(isActive)
        }
    }

    /// The release offered for installation, when ``status`` is ``UpdateStatus/updateAvailable(_:)``.
    public var availableRelease: UpdateRelease? {
        guard case .updateAvailable(let release) = status else { return nil }
        return release
    }

    private func setActive(_ isActive: Bool) {
        guard isActive != self.isActive else { return }
        self.isActive = isActive
        lifecycle += 1
        if isActive {
            startPolling()
            launchReporter.appBecameActive()
        } else {
            pollingTask?.cancel()
            pollingTask = nil
            cancelCheck()
            installationTask?.cancel()
            launchReporter.cancel()
        }
    }
}
