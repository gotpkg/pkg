import Foundation

/// The build of the app that is running.
public struct RunningBuild: Equatable, Sendable {
    /// The app's bundle identifier.
    public let bundleIdentifier: String

    /// The build number, from `CFBundleVersion`.
    public let build: String

    /// The expiry of the provisioning profile embedded in the app, or `nil` when the bundle contains no readable
    /// profile, as in Simulator builds.
    ///
    /// iOS stops launching the app after this time unless a build with a newer profile replaces it.
    public let profileExpiresAt: Date?

    /// The marketing version, from `CFBundleShortVersionString`.
    public let version: String

    let numericBuild: NumericVersion
    let numericVersion: NumericVersion

    /// The app's presence scheme when its `CFBundleURLTypes` register it, or `nil`.
    let presenceScheme: String?

    init(bundle: Bundle) throws(UpdateConfigurationError) {
        try self.init(
            bundleIdentifier: bundle.bundleIdentifier,
            version: bundle.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String,
            build: bundle.object(forInfoDictionaryKey: "CFBundleVersion") as? String,
            profileExpiresAt: EmbeddedProvisioningProfile.expirationDate(in: bundle),
            registeredURLSchemes: Self.registeredURLSchemes(in: bundle)
        )
    }

    init(
        bundleIdentifier: String?,
        version: String?,
        build: String?,
        profileExpiresAt: Date?,
        registeredURLSchemes: [String] = []
    ) throws(UpdateConfigurationError) {
        guard let bundleIdentifier, !bundleIdentifier.isEmpty else {
            throw .missingBundleIdentifier
        }
        guard let version, let numericVersion = NumericVersion(version) else {
            throw .invalidVersion(version)
        }
        guard let build, let numericBuild = NumericVersion(build) else {
            throw .invalidBuild(build)
        }
        self.bundleIdentifier = bundleIdentifier
        self.build = build
        self.numericBuild = numericBuild
        self.numericVersion = numericVersion
        self.presenceScheme = PresenceScheme.registered(
            in: registeredURLSchemes,
            bundleIdentifier: bundleIdentifier
        )
        self.profileExpiresAt = profileExpiresAt
        self.version = version
    }

    private static func registeredURLSchemes(in bundle: Bundle) -> [String] {
        let urlTypes = bundle.object(forInfoDictionaryKey: "CFBundleURLTypes") as? [[String: Any]]
        return (urlTypes ?? []).flatMap { $0["CFBundleURLSchemes"] as? [String] ?? [] }
    }

    func isOlder(than release: UpdateRelease) -> Bool {
        guard let releaseVersion = NumericVersion(release.version),
            let releaseBuild = NumericVersion(release.build)
        else {
            return false
        }
        return (numericVersion, numericBuild) < (releaseVersion, releaseBuild)
    }
}
