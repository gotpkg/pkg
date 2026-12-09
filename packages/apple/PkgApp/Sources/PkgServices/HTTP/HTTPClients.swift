import Foundation
import OpenAPIRuntime
import OpenAPIURLSession
import PkgDomain
import ServerOpenAPI

/// URL sessions and generated clients for one server. Every session is ephemeral: no cookies,
/// cache or credentials persist or reach another origin.
enum HTTPClients {
    static func session() -> URLSession {
        let configuration = URLSessionConfiguration.ephemeral
        configuration.httpCookieAcceptPolicy = .never
        configuration.httpShouldSetCookies = false
        configuration.urlCache = nil
        configuration.requestCachePolicy = .reloadIgnoringLocalCacheData
        configuration.timeoutIntervalForRequest = 20
        return URLSession(configuration: configuration)
    }

    static func transport(_ session: URLSession) -> any ClientTransport {
        URLSessionTransport(configuration: .init(session: session))
    }

    static func client(
        for origin: ServerOrigin,
        transport: any ClientTransport,
        middlewares: [any ClientMiddleware]
    ) -> Client {
        Client(
            serverURL: origin.api,
            // The server's timestamps carry milliseconds.
            configuration: Configuration(dateTranscoder: .iso8601WithFractionalSeconds),
            transport: transport,
            middlewares: [ProblemMiddleware()] + middlewares
        )
    }
}
