import Foundation

/// The settings an app chooses for in-app updates.
///
/// Create one configuration when the app launches and pass it to ``UpdateController``. The initializer validates
/// every setting and reads the running build from the bundle, so a controller never starts with an unusable
/// configuration.
public struct UpdateConfiguration: Sendable {
    /// The interval between checks while the app is active when the app does not choose one: 15 minutes.
    public static let defaultCheckInterval: Duration = .seconds(15 * 60)

    /// The shortest interval between checks the SDK accepts: 60 seconds.
    public static let minimumCheckInterval: Duration = .seconds(60)

    /// How often the SDK checks while the app stays active.
    public let checkInterval: Duration

    /// Whether the SDK only installs on request or also prompts once for each new release.
    public let installationMode: InstallationMode

    /// The keychain access group in which pkg keeps the shared update credential, with the team prefix expanded.
    public let keychainAccessGroup: String

    /// The only server origin whose credential the SDK uses, or `nil` to use whichever server pkg is signed in to.
    public let pinnedOrigin: URL?

    /// Whether the SDK sends launch reports.
    public let reportsLaunches: Bool

    /// The bundle identifier, version, build, and provisioning expiry of the running app.
    public let runningBuild: RunningBuild

    /// The development team the SDK names as the app's team: the access group's prefix.
    public let teamIdentifier: String

    let pinnedServerOrigin: ServerOrigin?

    /// Creates a validated configuration.
    ///
    /// The team identifier sent with every request is the prefix of `keychainAccessGroup`, before its first period.
    /// Apple only lets an app join an access group prefixed with its own team, so an app that can read pkg's item
    /// shares pkg's team.
    ///
    /// - Parameters:
    ///   - keychainAccessGroup: Pkg's shared access group with `$(AppIdentifierPrefix)` expanded, such as
    ///     `ABCDE12345.dev.gotpkg.pkg.updates`.
    ///   - pinnedOrigin: An HTTPS server origin such as `https://apps.example.com`. When set, the SDK ignores a
    ///     shared credential that belongs to any other server and reports ``UpdateStatus/originMismatch(expected:actual:)``.
    ///   - checkInterval: How often to check while the app is active; at least ``minimumCheckInterval``.
    ///   - installationMode: ``InstallationMode/manual`` to install only on request, or
    ///     ``InstallationMode/automatic(preparation:)`` to also prompt once per release.
    ///   - reportsLaunches: Pass `false` to send no launch reports and create no installation ID.
    ///   - bundle: The bundle whose identifier, `CFBundleShortVersionString`, `CFBundleVersion`, and embedded
    ///     provisioning profile describe the running build.
    /// - Throws: ``UpdateConfigurationError`` when a setting or the bundle metadata is unusable.
    public init(
        keychainAccessGroup: String,
        pinnedOrigin: URL? = nil,
        checkInterval: Duration = defaultCheckInterval,
        installationMode: InstallationMode = .manual,
        reportsLaunches: Bool = true,
        bundle: Bundle = .main
    ) throws(UpdateConfigurationError) {
        try self.init(
            keychainAccessGroup: keychainAccessGroup,
            pinnedOrigin: pinnedOrigin,
            checkInterval: checkInterval,
            installationMode: installationMode,
            reportsLaunches: reportsLaunches,
            runningBuild: RunningBuild(bundle: bundle)
        )
    }

    init(
        keychainAccessGroup: String,
        pinnedOrigin: URL?,
        checkInterval: Duration,
        installationMode: InstallationMode,
        reportsLaunches: Bool,
        runningBuild: RunningBuild
    ) throws(UpdateConfigurationError) {
        guard let teamIdentifier = TeamIdentifier.prefix(ofAccessGroup: keychainAccessGroup) else {
            throw .invalidKeychainAccessGroup(keychainAccessGroup)
        }
        guard checkInterval >= Self.minimumCheckInterval else {
            throw .checkIntervalTooShort(checkInterval)
        }
        if let pinnedOrigin {
            guard let origin = ServerOrigin(pinnedOrigin) else {
                throw .invalidPinnedOrigin(pinnedOrigin)
            }
            pinnedServerOrigin = origin
        } else {
            pinnedServerOrigin = nil
        }
        self.checkInterval = checkInterval
        self.installationMode = installationMode
        self.keychainAccessGroup = keychainAccessGroup
        self.pinnedOrigin = pinnedServerOrigin?.url
        self.reportsLaunches = reportsLaunches
        self.runningBuild = runningBuild
        self.teamIdentifier = teamIdentifier
    }
}
