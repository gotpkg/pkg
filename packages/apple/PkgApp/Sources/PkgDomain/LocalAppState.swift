import Foundation

/// An installed bundle candidate. Missing metadata makes a same-bundle match unresolved.
public struct InstalledBundleCandidate: Equatable, Sendable {
    public let bundleID: String
    public let teamID: String?
    public let version: String?
    public let build: String?

    public init(bundleID: String, teamID: String?, version: String?, build: String?) {
        self.bundleID = bundleID
        self.teamID = teamID
        self.version = version
        self.build = build
    }
}

public enum InstalledBundleInventoryResult: Equatable, Sendable {
    case unavailable
    case incomplete([InstalledBundleCandidate])
    case complete([InstalledBundleCandidate])
}

public enum PresenceSchemeResult: Equatable, Sendable {
    case undeclared
    case declared(canOpen: Bool)
}

/// A launch on this device, not the server's aggregate launch report.
public struct LocalLaunchRecord: Equatable, Sendable {
    public let id: String
    public let origin: ServerOrigin
    public let teamID: String
    public let bundleID: String
    public let version: String
    public let build: String
    public let launchedAt: Date
    public let presenceScheme: String?

    public init(
        id: String,
        origin: ServerOrigin,
        teamID: String,
        bundleID: String,
        version: String,
        build: String,
        launchedAt: Date,
        presenceScheme: String?
    ) {
        self.id = id
        self.origin = origin
        self.teamID = teamID
        self.bundleID = bundleID
        self.version = version
        self.build = build
        self.launchedAt = launchedAt
        self.presenceScheme = presenceScheme
    }
}

/// Local presence and build evidence are independent of requests and server launch history.
public struct LocalAppState: Equatable, Sendable {
    public enum Presence: Equatable, Sendable {
        case unknown
        case notInstalled
        case installed
    }

    public enum Build: Equatable, Sendable {
        case unknown
        /// Read from the installed bundle: the build installed now.
        case exact(version: String, build: String)
        /// Last ran here after presence was observed. A same-scheme replacement installed since
        /// is undetectable until it runs, so this never says which build is installed now.
        case localLaunch(version: String, build: String)
    }

    public enum UpdateAvailability: Equatable, Sendable {
        case unknown
        case update
        case reinstall
        case downgrade
    }

    public let presence: Presence
    public let build: Build
    public let observedAt: Date?
    public let openURL: URL?

    public init(presence: Presence, build: Build, observedAt: Date?, openURL: URL? = nil) {
        self.presence = presence
        self.build = build
        self.observedAt = observedAt
        self.openURL = openURL
    }

    public static let unknown = Self(presence: .unknown, build: .unknown, observedAt: nil)

    public func updateAvailability(for artifact: Artifact?) -> UpdateAvailability {
        guard let artifact else { return .unknown }
        return updateAvailability(version: artifact.version, build: artifact.build)
    }

    public func updateAvailability(version: String, build newBuild: String) -> UpdateAvailability {
        guard presence == .installed, case .exact(let oldVersion, let oldBuild) = self.build,
            let oldV = NumericVersion(oldVersion), let newV = NumericVersion(version),
            let oldB = NumericVersion(oldBuild), let newB = NumericVersion(newBuild)
        else { return .unknown }
        if newV > oldV || (newV == oldV && newB > oldB) { return .update }
        if newV == oldV && newB == oldB { return .reinstall }
        return .downgrade
    }
}

public enum LocalAppObservation {
    public static func resolve(
        app: CatalogApp,
        accessibleApps: [CatalogApp],
        inventory: InstalledBundleInventoryResult,
        scheme: PresenceSchemeResult,
        origin: ServerOrigin,
        launchRecordAtPresenceCheck: LocalLaunchRecord?,
        launchRecordAfterPresenceCheck: LocalLaunchRecord?,
        previous: LocalAppState? = nil,
        observedAt: Date
    ) -> LocalAppState {
        let candidates: [InstalledBundleCandidate]
        let complete: Bool
        switch inventory {
        case .unavailable: (candidates, complete) = ([], false)
        case .incomplete(let found): (candidates, complete) = (found, false)
        case .complete(let found): (candidates, complete) = (found, true)
        }
        let matchingBundle = candidates.filter { $0.bundleID == app.bundleID }
        let matchingIdentity = matchingBundle.filter { $0.teamID == app.teamID }
        let unresolved =
            matchingBundle.contains { $0.teamID == nil }
            || matchingBundle.count > 1
            || matchingIdentity.contains { $0.version == nil || $0.build == nil }
        let ambiguousScheme = accessibleApps.contains {
            $0.bundleID == app.bundleID && $0.teamID != app.teamID
        }
        let usableScheme = app.presenceScheme != nil && !ambiguousScheme
        let openURL: URL? =
            if usableScheme, case .declared(canOpen: true) = scheme {
                app.presenceScheme.flatMap { URL(string: "\($0)://") }
            } else {
                nil
            }
        if complete, matchingIdentity.count == 1, !unresolved,
            let candidate = matchingIdentity.first,
            let version = candidate.version, let build = candidate.build
        {
            return LocalAppState(
                presence: .installed,
                build: .exact(version: version, build: build),
                observedAt: observedAt,
                openURL: openURL
            )
        }
        // The scheme is publicly computable and identifies no bundle or team, so it never
        // overrides an exact inventory's absence or team mismatch.
        if complete && !unresolved {
            return LocalAppState(presence: .notInstalled, build: .unknown, observedAt: observedAt)
        }
        if usableScheme, case .declared(canOpen: true) = scheme {
            let latest = launchRecordAfterPresenceCheck
            let fresh =
                latest != nil && latest?.id != launchRecordAtPresenceCheck?.id
                && latest?.origin == origin && latest?.teamID == app.teamID
                && latest?.bundleID == app.bundleID
            return LocalAppState(
                presence: .installed,
                build: fresh
                    ? .localLaunch(version: latest!.version, build: latest!.build) : .unknown,
                observedAt: observedAt,
                openURL: openURL
            )
        }
        if ambiguousScheme {
            return LocalAppState(presence: .unknown, build: .unknown, observedAt: observedAt)
        }
        if usableScheme, case .declared(canOpen: false) = scheme {
            if !unresolved && app.allReleasesHavePresenceScheme {
                return LocalAppState(
                    presence: .notInstalled,
                    build: .unknown,
                    observedAt: observedAt
                )
            }
            return LocalAppState(presence: .unknown, build: .unknown, observedAt: observedAt)
        }
        if unresolved {
            return LocalAppState(presence: .unknown, build: .unknown, observedAt: observedAt)
        }
        // Absence outlives a skipped check only while the scheme still covers every release: a
        // build without it may have been installed since.
        if previous?.presence == .notInstalled,
            !usableScheme || !app.allReleasesHavePresenceScheme
        {
            return LocalAppState(presence: .unknown, build: .unknown, observedAt: observedAt)
        }
        return previous ?? .unknown
    }
}
