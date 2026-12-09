import CryptoKit
import Foundation

/// One authorization request pkg started and has not finished: the values its callback and
/// token exchange need. pkg keeps it in the keychain so that a callback still completes after
/// suspension or relaunch, for example when a sign-in link opens from Mail.
public struct PendingAuthorization: Codable, Equatable, Sendable {
    /// How long a request may wait for its callback.
    public static let lifetime: TimeInterval = 15 * 60

    public let origin: ServerOrigin
    public let oauth: OAuthConfiguration
    public let state: String
    public let codeVerifier: String
    public let createdAt: Date

    /// A request with a fresh `state` and PKCE verifier, each from 32 random bytes.
    public init(
        origin: ServerOrigin,
        oauth: OAuthConfiguration,
        stateBytes: [UInt8],
        verifierBytes: [UInt8],
        createdAt: Date
    ) {
        self.origin = origin
        self.oauth = oauth
        state = Base64URL.encode(stateBytes)
        codeVerifier = Base64URL.encode(verifierBytes)
        self.createdAt = createdAt
    }

    /// `BASE64URL(SHA256(code_verifier))`, the S256 challenge (RFC 7636).
    public var codeChallenge: String {
        Base64URL.encode(Array(SHA256.hash(data: Data(codeVerifier.utf8))))
    }

    public func isExpired(at now: Date) -> Bool {
        now.timeIntervalSince(createdAt) >= Self.lifetime || now < createdAt
    }

    /// The URL that starts this request at the server's authorization endpoint.
    public var authorizationURL: URL {
        oauth.authorizationEndpoint.appending(queryItems: [
            URLQueryItem(name: "response_type", value: "code"),
            URLQueryItem(name: "client_id", value: oauth.clientID),
            URLQueryItem(name: "redirect_uri", value: oauth.redirectURI.absoluteString),
            URLQueryItem(name: "scope", value: oauth.scopes.joined(separator: " ")),
            URLQueryItem(name: "state", value: state),
            URLQueryItem(name: "code_challenge", value: codeChallenge),
            URLQueryItem(name: "code_challenge_method", value: "S256"),
            URLQueryItem(name: "resource", value: oauth.audience),
        ])
    }
}

/// Unpadded base64url (RFC 4648 section 5).
public enum Base64URL {
    public static func encode(_ bytes: [UInt8]) -> String {
        Data(bytes).base64EncodedString()
            .replacingOccurrences(of: "+", with: "-")
            .replacingOccurrences(of: "/", with: "_")
            .replacingOccurrences(of: "=", with: "")
    }
}
