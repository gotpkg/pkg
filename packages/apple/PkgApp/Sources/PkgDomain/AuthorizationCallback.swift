import Foundation

/// An OAuth authorization response delivered to `pkg-server://oauth/callback`, from
/// `ASWebAuthenticationSession` or from Safari after a sign-in link opened in Mail.
public enum AuthorizationCallback {
    /// Whether `url` is addressed to pkg's OAuth callback at all.
    public static func isCallback(_ url: URL) -> Bool {
        url.scheme?.lowercased() == ServerProtocol.urlScheme && url.host() == "oauth"
            && url.path() == "/callback"
    }

    /// The authorization code `url` carries, when it answers `pending`.
    ///
    /// A callback is accepted only with a pending request that has not expired, the same
    /// `state`, and an `iss` equal to the server's issuer (RFC 9207). A callback that carries a
    /// token anywhere is refused: pkg's flow never puts one in a URL.
    public static func code(
        from url: URL,
        answering pending: PendingAuthorization?,
        at now: Date
    ) throws(CallbackRejection) -> String {
        guard isCallback(url) else { throw .notACallback }
        let items = parameters(of: url)
        let tokenNames: Set = ["access_token", "refresh_token", "id_token"]
        guard items.allSatisfy({ !tokenNames.contains($0.name) }) else { throw .carriesToken }
        guard let pending else { throw .noPendingRequest }
        guard value("state", in: items) == pending.state else { throw .stateMismatch }
        guard !pending.isExpired(at: now) else { throw .expired }
        guard value("iss", in: items) == pending.oauth.issuer else { throw .issuerMismatch }
        if let error = value("error", in: items) {
            throw .authorizationFailed(error, description: value("error_description", in: items))
        }
        guard let code = value("code", in: items), !code.isEmpty else { throw .missingCode }
        return code
    }

    /// Query and fragment parameters together, so a token in either is seen.
    private static func parameters(of url: URL) -> [URLQueryItem] {
        let components = URLComponents(url: url, resolvingAgainstBaseURL: false)
        var fragment = URLComponents()
        fragment.percentEncodedQuery = components?.percentEncodedFragment
        return (components?.queryItems ?? []) + (fragment.queryItems ?? [])
    }

    /// The value of `name` when it occurs exactly once.
    private static func value(_ name: String, in items: [URLQueryItem]) -> String? {
        let matches = items.filter { $0.name == name }
        return matches.count == 1 ? matches[0].value : nil
    }
}

/// Why pkg refused an OAuth callback. A refusal changes no connection or credential.
public enum CallbackRejection: Error, Equatable, Sendable {
    case notACallback
    /// pkg has no sign-in waiting for a callback.
    case noPendingRequest
    case stateMismatch
    /// The pending request is older than ``PendingAuthorization/lifetime``.
    case expired
    /// `iss` is missing or names another authorization server.
    case issuerMismatch
    /// The callback carries an access, refresh or ID token.
    case carriesToken
    /// The server answered with an OAuth error, such as `access_denied`.
    case authorizationFailed(String, description: String?)
    case missingCode
}
