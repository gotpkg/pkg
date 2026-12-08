import Foundation
import StoreDomain
import StoreFeature

/// The OAuth 2.0 token and revocation endpoints (RFC 6749, RFC 7009) for the public `pkg-ios`
/// client, with form-encoded requests and the API resource (RFC 8707) on every token request.
public struct TokenEndpointService: OAuthTokenEndpoint {
    private static let maximumResponseBytes = 64 * 1024

    public init() {}

    public func exchange(code: String, for pending: PendingAuthorization) async throws -> TokenSet {
        let oauth = pending.oauth
        return try await tokens(
            at: oauth.tokenEndpoint,
            form: [
                "grant_type": "authorization_code",
                "code": code,
                "redirect_uri": oauth.redirectURI.absoluteString,
                "client_id": oauth.clientID,
                "code_verifier": pending.codeVerifier,
                "resource": oauth.audience,
            ],
            previousRefreshToken: nil
        )
    }

    public func refresh(_ tokens: TokenSet, with oauth: OAuthConfiguration) async throws -> TokenSet
    {
        try await self.tokens(
            at: oauth.tokenEndpoint,
            form: [
                "grant_type": "refresh_token",
                "refresh_token": tokens.refreshToken,
                "client_id": oauth.clientID,
                "resource": oauth.audience,
            ],
            previousRefreshToken: tokens.refreshToken
        )
    }

    public func revoke(refreshToken: String, with oauth: OAuthConfiguration) async throws {
        let (_, response) = try await post(
            to: oauth.revocationEndpoint,
            form: [
                "token": refreshToken,
                "token_type_hint": "refresh_token",
                "client_id": oauth.clientID,
            ]
        )
        guard response.statusCode == 200 else {
            throw StoreAPIError.problem(
                code: "oauth.revocation-failed",
                status: response.statusCode,
                detail: ""
            )
        }
    }

    private func tokens(
        at endpoint: URL,
        form: [String: String],
        previousRefreshToken: String?
    ) async throws -> TokenSet {
        let (data, response) = try await post(to: endpoint, form: form)
        guard response.statusCode == 200 else { throw Self.error(from: data) }
        guard let body = try? JSONDecoder().decode(TokenResponse.self, from: data),
            body.tokenType.lowercased() == "bearer", !body.accessToken.isEmpty,
            let refreshToken = body.refreshToken ?? previousRefreshToken
        else { throw OAuthTokenError.malformedResponse }
        return TokenSet(accessToken: body.accessToken, refreshToken: refreshToken)
    }

    private func post(to endpoint: URL, form: [String: String]) async throws -> (
        Data, HTTPURLResponse
    ) {
        var request = URLRequest(url: endpoint)
        request.httpMethod = "POST"
        request.setValue("application/x-www-form-urlencoded", forHTTPHeaderField: "Content-Type")
        request.setValue("application/json", forHTTPHeaderField: "Accept")
        request.httpBody = Data(Self.formEncoded(form).utf8)
        let session = HTTPClients.session()
        defer { session.finishTasksAndInvalidate() }
        do {
            let (bytes, response) = try await session.bytes(for: request)
            guard let response = response as? HTTPURLResponse else {
                throw OAuthTokenError.malformedResponse
            }
            var data = Data()
            for try await byte in bytes {
                data.append(byte)
                guard data.count <= Self.maximumResponseBytes else {
                    throw OAuthTokenError.malformedResponse
                }
            }
            return (data, response)
        } catch let error as URLError where error.code == .cancelled {
            throw CancellationError()
        } catch is URLError {
            throw StoreAPIError.offline
        }
    }

    static func formEncoded(_ form: [String: String]) -> String {
        var allowed = CharacterSet.alphanumerics
        allowed.insert(charactersIn: "-._~")
        return form.sorted { $0.key < $1.key }
            .map { key, value in
                let escape = { (text: String) in
                    text.addingPercentEncoding(withAllowedCharacters: allowed) ?? ""
                }
                return "\(escape(key))=\(escape(value))"
            }
            .joined(separator: "&")
    }

    static func error(from data: Data) -> OAuthTokenError {
        struct ErrorResponse: Decodable {
            let error: String
        }
        guard let response = try? JSONDecoder().decode(ErrorResponse.self, from: data) else {
            return .malformedResponse
        }
        return response.error == "invalid_grant" ? .invalidGrant : .refused(response.error)
    }
}

private struct TokenResponse: Decodable {
    let accessToken: String
    let tokenType: String
    let refreshToken: String?

    enum CodingKeys: String, CodingKey {
        case accessToken = "access_token"
        case tokenType = "token_type"
        case refreshToken = "refresh_token"
    }
}
