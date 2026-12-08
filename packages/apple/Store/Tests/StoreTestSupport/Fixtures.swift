import Foundation
import StoreDomain

/// Stores, apps and builds for tests.
public enum Fixtures {
    public static let now = Date(timeIntervalSince1970: 1_800_000_000)

    public static func origin(_ host: String = "store.example") -> StoreOrigin {
        try! StoreOrigin("https://\(host)")
    }

    public static func oauth(_ host: String = "store.example") -> OAuthConfiguration {
        OAuthConfiguration(
            issuer: "https://\(host)/api/auth",
            authorizationEndpoint: URL(string: "https://\(host)/api/auth/oauth2/authorize")!,
            tokenEndpoint: URL(string: "https://\(host)/api/auth/oauth2/token")!,
            revocationEndpoint: URL(string: "https://\(host)/api/auth/oauth2/revoke")!,
            audience: "https://\(host)/api",
            scopes: ["store", "offline_access"],
            clientID: OAuthConfiguration.iosClientID,
            redirectURI: OAuthConfiguration.redirectURI
        )
    }

    public static func discovery(_ host: String = "store.example", name: String = "Family Apps")
        -> StoreDiscovery
    {
        try! StoreDiscovery(
            asked: origin(host),
            name: name,
            statedOrigin: "https://\(host)",
            protocolVersions: [1],
            oauth: oauth(host)
        )
    }

    public static func connection(_ host: String = "store.example", client: String = "client-1")
        -> StoreConnection
    {
        StoreConnection(discovery: discovery(host), clientInstallationID: client)
    }

    /// The OAuth callback answering `pending` with `code`.
    public static func callback(answering pending: PendingAuthorization, code: String = "code-1")
        -> URL
    {
        var components = URLComponents(string: "pkg-store://oauth/callback")!
        components.queryItems = [
            URLQueryItem(name: "code", value: code),
            URLQueryItem(name: "state", value: pending.state),
            URLQueryItem(name: "iss", value: pending.oauth.issuer),
        ]
        return components.url!
    }

    public static func artifact(
        id: String = "artifact-1",
        state: Artifact.State = .available,
        expiresAt: Date = now.addingTimeInterval(30 * 86_400),
        minimumOS: String = "27.0"
    ) -> Artifact {
        Artifact(
            id: id,
            version: "1.2",
            build: "1800000000",
            size: 52_000_000,
            minimumOS: minimumOS,
            signingMode: .development,
            profileExpiresAt: expiresAt,
            publishedAt: now.addingTimeInterval(-3600),
            state: state,
            isCurrent: true,
            notes: "Fixes the sync.",
            compatibilityChanges: []
        )
    }

    public static func app(
        id: String = "app-1",
        name: String = "Boxie",
        current: Artifact? = artifact(),
        caller: CallerAppState = CallerAppState(
            lastRequest: nil,
            lastReport: nil,
            updateAvailable: false
        )
    ) -> CatalogApp {
        CatalogApp(
            id: id,
            name: name,
            description: "Shared photo boxes",
            bundleID: "dev.example.boxie",
            teamID: "ABCDE12345",
            hasArtwork: false,
            current: current,
            caller: caller
        )
    }

    public static let member = Member(
        id: "member-1",
        email: "noah@example.com",
        name: "Noah",
        initials: "N",
        hasImage: false,
        isAdministrator: false
    )
}
