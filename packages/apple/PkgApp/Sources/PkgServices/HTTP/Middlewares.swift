import Foundation
import HTTPTypes
import OpenAPIRuntime
import PkgFeature

/// Turns every error response into ``ServerAPIError``: problem details by their stable `code`,
/// and transport failures as ``ServerAPIError/offline``. Operations then handle success only.
struct ProblemMiddleware: ClientMiddleware {
    /// Problem details are small; a larger error body is not read.
    static let maximumProblemBytes = 64 * 1024

    func intercept(
        _ request: HTTPRequest,
        body: HTTPBody?,
        baseURL: URL,
        operationID: String,
        next: (HTTPRequest, HTTPBody?, URL) async throws -> (HTTPResponse, HTTPBody?)
    ) async throws -> (HTTPResponse, HTTPBody?) {
        let (response, responseBody) = try await next(request, body, baseURL)
        guard response.status.code >= 400 else { return (response, responseBody) }
        var problem = Data()
        if let responseBody {
            problem =
                (try? await Data(collecting: responseBody, upTo: Self.maximumProblemBytes))
                ?? Data()
        }
        throw Self.error(status: response.status.code, body: problem)
    }

    static func error(status: Int, body: Data) -> ServerAPIError {
        struct Problem: Decodable {
            let code: String
            let detail: String?
        }
        if status == 401 { return .sessionEnded }
        guard let problem = try? JSONDecoder().decode(Problem.self, from: body) else {
            return .problem(code: "http.\(status)", status: status, detail: "")
        }
        return .problem(code: problem.code, status: status, detail: problem.detail ?? "")
    }
}

/// Authorizes each request with the connection's access token. On 401 it retries once with a
/// refreshed token; a second 401 ends the session.
struct BearerMiddleware: ClientMiddleware {
    let tokens: TokenSource

    func intercept(
        _ request: HTTPRequest,
        body: HTTPBody?,
        baseURL: URL,
        operationID: String,
        next: (HTTPRequest, HTTPBody?, URL) async throws -> (HTTPResponse, HTTPBody?)
    ) async throws -> (HTTPResponse, HTTPBody?) {
        let token = await tokens.current.accessToken
        let response = try await next(authorized(request, with: token), body, baseURL)
        guard response.0.status == .unauthorized else { return response }
        let fresh = try await tokens.accessToken(replacing: token)
        let retried = try await next(authorized(request, with: fresh), body, baseURL)
        if retried.0.status == .unauthorized { await tokens.endSession() }
        return retried
    }

    private func authorized(_ request: HTTPRequest, with token: String) -> HTTPRequest {
        var request = request
        request.headerFields[.authorization] = "Bearer \(token)"
        return request
    }
}

/// Maps what the generated client throws to the errors features handle.
enum ClientErrors {
    static func map(_ error: any Error) -> any Error {
        let underlying = (error as? ClientError)?.underlyingError ?? error
        switch underlying {
        case let error as ServerAPIError: return error
        case let error as URLError where error.code == .cancelled: return CancellationError()
        case is URLError: return ServerAPIError.offline
        case is CancellationError: return underlying
        default: return ServerAPIError.unexpectedResponse(String(describing: underlying))
        }
    }
}
