import Foundation

/// An app in the server's catalog, identified by its signing team and bundle identifier.
public struct CatalogApp: Identifiable, Equatable, Sendable {
    public let id: String
    public let name: String
    public let description: String?
    public let bundleID: String
    public let teamID: String
    public let hasArtwork: Bool
    /// The build the server offers for installation, or `nil` when it offers none.
    public let current: Artifact?
    public let caller: CallerAppState
    /// Who may download the app; the server tells administrators only, so `nil` for members.
    public let audience: Audience?
    public let presenceScheme: String?
    public let allReleasesHavePresenceScheme: Bool

    public init(
        id: String,
        name: String,
        description: String?,
        bundleID: String,
        teamID: String,
        hasArtwork: Bool,
        current: Artifact?,
        caller: CallerAppState,
        audience: Audience? = nil,
        presenceScheme: String? = nil,
        allReleasesHavePresenceScheme: Bool = false
    ) {
        self.id = id
        self.name = name
        self.description = description
        self.bundleID = bundleID
        self.teamID = teamID
        self.hasArtwork = hasArtwork
        self.current = current
        self.caller = caller
        self.audience = audience
        self.presenceScheme = presenceScheme
        self.allReleasesHavePresenceScheme = allReleasesHavePresenceScheme
    }
}

/// Who may download an app: the members of any of its groups, and administrators always.
public enum Audience: Equatable, Sendable {
    /// The app names All members, the built-in group of everyone invited.
    case allMembers
    /// The members of these custom groups, by name.
    case groups([String])
    /// The app names no group.
    case administratorsOnly

    /// One of an app's groups, as the server names it.
    public struct Group: Equatable, Sendable {
        public let name: String
        public let isBuiltIn: Bool

        public init(name: String, isBuiltIn: Bool) {
            self.name = name
            self.isBuiltIn = isBuiltIn
        }
    }

    public init(groups: [Group]) {
        if groups.contains(where: \.isBuiltIn) {
            self = .allMembers
        } else if groups.isEmpty {
            self = .administratorsOnly
        } else {
            self = .groups(groups.map(\.name))
        }
    }
}

/// What the server knows about the signed-in member and one app. A request is not evidence of
/// installation; only a launch report says that a build ran.
public struct CallerAppState: Equatable, Sendable {
    public struct Request: Equatable, Sendable {
        public let artifactID: String
        public let requestedAt: Date

        public init(artifactID: String, requestedAt: Date) {
            self.artifactID = artifactID
            self.requestedAt = requestedAt
        }
    }

    public struct Report: Equatable, Sendable {
        public let version: String
        public let build: String
        public let lastSeenAt: Date

        public init(version: String, build: String, lastSeenAt: Date) {
            self.version = version
            self.build = build
            self.lastSeenAt = lastSeenAt
        }
    }

    public let lastRequest: Request?
    /// The newest build the member's copies reported running; only apps with the SDK report.
    public let lastReport: Report?
    /// Whether a reported build is older than the current one, as the server judges it.
    public let updateAvailable: Bool

    public init(lastRequest: Request?, lastReport: Report?, updateAvailable: Bool) {
        self.lastRequest = lastRequest
        self.lastReport = lastReport
        self.updateAvailable = updateAvailable
    }
}

/// One immutable signed build of an app.
public struct Artifact: Identifiable, Equatable, Sendable {
    public enum SigningMode: Equatable, Sendable {
        case development
        case adHoc
        /// A mode this build of pkg does not know.
        case other(String)
    }

    public enum State: Equatable, Sendable {
        case available
        case withdrawn
        case expired
        /// A state this build of pkg does not know; it is not offered for installation.
        case other(String)
    }

    public let id: String
    public let version: String
    public let build: String
    public let size: Int
    public let minimumOS: String
    public let signingMode: SigningMode
    public let profileExpiresAt: Date
    public let publishedAt: Date
    public let state: State
    public let isCurrent: Bool
    public let notes: String
    public let compatibilityChanges: [CompatibilityChange]

    public init(
        id: String,
        version: String,
        build: String,
        size: Int,
        minimumOS: String,
        signingMode: SigningMode,
        profileExpiresAt: Date,
        publishedAt: Date,
        state: State,
        isCurrent: Bool,
        notes: String,
        compatibilityChanges: [CompatibilityChange]
    ) {
        self.id = id
        self.version = version
        self.build = build
        self.size = size
        self.minimumOS = minimumOS
        self.signingMode = signingMode
        self.profileExpiresAt = profileExpiresAt
        self.publishedAt = publishedAt
        self.state = state
        self.isCurrent = isCurrent
        self.notes = notes
        self.compatibilityChanges = compatibilityChanges
    }

    /// Whether this iPhone can be offered the build now, and if not, why.
    public func installability(onOS osVersion: NumericVersion, at now: Date) -> Installability {
        switch state {
        case .withdrawn: return .withdrawn
        case .expired: return .profileExpired(profileExpiresAt)
        case .other: return .unavailable
        case .available: break
        }
        if profileExpiresAt <= now { return .profileExpired(profileExpiresAt) }
        guard let minimum = NumericVersion(minimumOS) else { return .unavailable }
        if osVersion < minimum { return .requiresNewerOS(minimumOS) }
        return .installable
    }
}

/// Whether a build can be requested for installation on this iPhone.
public enum Installability: Equatable, Sendable {
    case installable
    case withdrawn
    /// The build's provisioning profile expired at this time; iOS would refuse to run it.
    case profileExpired(Date)
    /// The build needs at least this iOS version.
    case requiresNewerOS(String)
    /// The server reports a state or minimum iOS version this build of pkg cannot interpret.
    case unavailable
}

/// A change to an entitlement that affects data or services, from the app's previous current
/// build to this one.
public struct CompatibilityChange: Equatable, Sendable {
    public enum Kind: Equatable, Sendable {
        case iCloudContainers
        case iCloudEnvironment
        case pushEnvironment
        case appGroups
        case keychainAccessGroups
        case associatedDomains
        case other(String)
    }

    public let kind: Kind
    public let previous: [String]
    public let current: [String]

    public init(kind: Kind, previous: [String], current: [String]) {
        self.kind = kind
        self.previous = previous
        self.current = current
    }
}

/// One page of a paginated list, and the cursor for the next page.
public struct Page<Item: Sendable>: Sendable {
    public let items: [Item]
    public let nextCursor: String?

    public init(items: [Item], nextCursor: String?) {
        self.items = items
        self.nextCursor = nextCursor
    }
}

extension Page: Equatable where Item: Equatable {}
