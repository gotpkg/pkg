import Foundation

/// The signed-in member.
public struct Member: Equatable, Sendable {
    public let id: String
    public let email: String
    public let name: String
    /// One or two letters from the name, shown without an image.
    public let initials: String
    public let hasImage: Bool
    public let isAdministrator: Bool

    public init(
        id: String,
        email: String,
        name: String,
        initials: String,
        hasImage: Bool,
        isAdministrator: Bool
    ) {
        self.id = id
        self.email = email
        self.name = name
        self.initials = initials
        self.hasImage = hasImage
        self.isAdministrator = isAdministrator
    }
}

/// A build that the server's update protocol reported running in one of the member's app
/// installations.
public struct ReportedInstallation: Identifiable, Equatable, Sendable {
    public let id: String
    public let appID: String?
    public let appName: String?
    public let bundleID: String
    public let version: String
    public let build: String
    public let osVersion: String
    public let firstSeenAt: Date
    public let lastSeenAt: Date
    public let updateAvailable: Bool

    public init(
        id: String,
        appID: String?,
        appName: String?,
        bundleID: String,
        version: String,
        build: String,
        osVersion: String,
        firstSeenAt: Date,
        lastSeenAt: Date,
        updateAvailable: Bool
    ) {
        self.id = id
        self.appID = appID
        self.appName = appName
        self.bundleID = bundleID
        self.version = version
        self.build = build
        self.osVersion = osVersion
        self.firstSeenAt = firstSeenAt
        self.lastSeenAt = lastSeenAt
        self.updateAvailable = updateAvailable
    }
}

/// A short-lived capability to install one artifact. Opening its URL hands the request to iOS;
/// it is not evidence of installation.
public struct InstallationGrant: Equatable, Sendable {
    public let artifactID: String
    public let itmsServicesURL: URL
    public let expiresAt: Date

    public init(artifactID: String, itmsServicesURL: URL, expiresAt: Date) {
        self.artifactID = artifactID
        self.itmsServicesURL = itmsServicesURL
        self.expiresAt = expiresAt
    }
}

/// A fresh shared update credential the server issued to this client installation.
public struct IssuedUpdateCredential: Equatable, Sendable {
    public let origin: ServerOrigin
    public let protocolVersion: Int
    public let credential: String
    public let expiresAt: Date

    public init(origin: ServerOrigin, protocolVersion: Int, credential: String, expiresAt: Date) {
        self.origin = origin
        self.protocolVersion = protocolVersion
        self.credential = credential
        self.expiresAt = expiresAt
    }

    public var item: SharedUpdateItem {
        SharedUpdateItem(
            origin: origin,
            protocolVersion: protocolVersion,
            credential: credential,
            expiresAt: expiresAt
        )
    }
}

/// The APNs environment a signed build of pkg registers in.
public enum PushEnvironment: String, Equatable, Sendable {
    case development
    case production
}

/// A notification's reference to an app and build at a server; nothing else is trusted from it.
public struct NotificationReference: Equatable, Sendable {
    public let origin: ServerOrigin
    public let appID: String
    public let artifactID: String

    /// The `pkg` dictionary of a notification's payload: `origin`, `app` and `artifact`.
    public init?(userInfo: [AnyHashable: Any]) {
        guard let pkg = userInfo["pkg"] as? [String: Any],
            let origin = (pkg["origin"] as? String).flatMap({ try? ServerOrigin($0) }),
            let appID = pkg["app"] as? String, !appID.isEmpty,
            let artifactID = pkg["artifact"] as? String, !artifactID.isEmpty
        else { return nil }
        self.origin = origin
        self.appID = appID
        self.artifactID = artifactID
    }

    public init(origin: ServerOrigin, appID: String, artifactID: String) {
        self.origin = origin
        self.appID = appID
        self.artifactID = artifactID
    }
}
