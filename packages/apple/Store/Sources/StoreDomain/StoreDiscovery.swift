import Foundation

/// What a store says about itself before sign-in (`GET /api/store`), checked against the origin
/// pkg asked and against what this build of pkg can use.
public struct StoreDiscovery: Equatable, Sendable {
    public let name: String
    public let origin: StoreOrigin
    public let protocolVersions: Set<Int>
    public let oauth: OAuthConfiguration

    /// Accepts a discovery document only when it describes the store at `origin`, offers a store
    /// protocol version pkg speaks, and registers pkg's iOS client with pkg's fixed callback on
    /// endpoints at that same origin.
    public init(
        asked origin: StoreOrigin,
        name: String,
        statedOrigin: String,
        protocolVersions: [Int],
        oauth: OAuthConfiguration
    ) throws(DiscoveryError) {
        guard (try? StoreOrigin(statedOrigin)) == origin else { throw .differentOrigin }
        guard !StoreProtocol.supportedVersions.isDisjoint(with: protocolVersions) else {
            throw .unsupportedProtocol
        }
        guard oauth.clientID == OAuthConfiguration.iosClientID,
            oauth.redirectURI == OAuthConfiguration.redirectURI
        else { throw .clientMismatch }
        guard
            [oauth.authorizationEndpoint, oauth.tokenEndpoint, oauth.revocationEndpoint]
                .allSatisfy(origin.contains)
        else { throw .foreignEndpoint }
        self.name = name
        self.origin = origin
        self.protocolVersions = Set(protocolVersions)
        self.oauth = oauth
    }
}

/// The store's OAuth authorization server, as pkg's iOS client uses it.
public struct OAuthConfiguration: Codable, Equatable, Sendable {
    /// The preconfigured public client for pkg on iOS.
    public static let iosClientID = "pkg-ios"
    /// pkg's fixed callback, the same for every build and every store.
    public static let redirectURI = URL(string: "pkg-store://oauth/callback")!

    public let issuer: String
    public let authorizationEndpoint: URL
    public let tokenEndpoint: URL
    public let revocationEndpoint: URL
    /// The API resource (RFC 8707) access tokens are issued for.
    public let audience: String
    public let scopes: [String]
    public let clientID: String
    public let redirectURI: URL

    public init(
        issuer: String,
        authorizationEndpoint: URL,
        tokenEndpoint: URL,
        revocationEndpoint: URL,
        audience: String,
        scopes: [String],
        clientID: String,
        redirectURI: URL
    ) {
        self.issuer = issuer
        self.authorizationEndpoint = authorizationEndpoint
        self.tokenEndpoint = tokenEndpoint
        self.revocationEndpoint = revocationEndpoint
        self.audience = audience
        self.scopes = scopes
        self.clientID = clientID
        self.redirectURI = redirectURI
    }
}

/// Why pkg will not connect to a store it reached.
public enum DiscoveryError: Error, Equatable, Sendable {
    /// The store names an origin other than the one pkg asked.
    case differentOrigin
    /// The store speaks no store protocol version this build of pkg does.
    case unsupportedProtocol
    /// The store does not register `pkg-ios` with pkg's callback.
    case clientMismatch
    /// An OAuth endpoint lies outside the store's origin.
    case foreignEndpoint
}
