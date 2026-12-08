import Foundation

/// Sends update-protocol requests with an ephemeral `URLSession` that keeps no cookies or cache and follows no
/// redirects.
public final class URLSessionUpdateServiceLoader: UpdateServiceLoading {
    private let session: URLSession

    /// Creates a loader whose requests time out after 30 seconds.
    public convenience init() {
        let configuration = URLSessionConfiguration.ephemeral
        configuration.httpCookieAcceptPolicy = .never
        configuration.httpShouldSetCookies = false
        configuration.requestCachePolicy = .reloadIgnoringLocalCacheData
        configuration.timeoutIntervalForRequest = 30
        configuration.timeoutIntervalForResource = 30
        configuration.urlCache = nil
        self.init(configuration: configuration)
    }

    init(configuration: URLSessionConfiguration) {
        session = URLSession(
            configuration: configuration,
            delegate: RedirectRefusal(),
            delegateQueue: nil
        )
    }

    deinit {
        session.finishTasksAndInvalidate()
    }

    /// Sends a request, reading at most `maximumBodySize` bytes of the response body.
    public func response(for request: URLRequest, maximumBodySize: Int) async throws -> (
        Data, HTTPURLResponse
    ) {
        let (bytes, response) = try await session.bytes(for: request)
        guard let response = response as? HTTPURLResponse else {
            throw UpdateServiceLoadingError.invalidResponse
        }
        guard response.expectedContentLength <= Int64(maximumBodySize) else {
            throw UpdateServiceLoadingError.responseTooLarge
        }
        var body = Data()
        for try await byte in bytes {
            guard body.count < maximumBodySize else {
                throw UpdateServiceLoadingError.responseTooLarge
            }
            body.append(byte)
        }
        return (body, response)
    }
}

private final class RedirectRefusal: NSObject, URLSessionTaskDelegate, Sendable {
    func urlSession(
        _ session: URLSession,
        task: URLSessionTask,
        willPerformHTTPRedirection response: HTTPURLResponse,
        newRequest request: URLRequest
    ) async -> URLRequest? {
        nil
    }
}
