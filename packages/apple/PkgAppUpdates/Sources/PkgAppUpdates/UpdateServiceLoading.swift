import Foundation

/// Sends requests to the server's update protocol.
///
/// The SDK builds each request, including its bearer credential, and validates each response. A loader only moves
/// bytes; it must not follow redirects to another origin or keep cookies.
public protocol UpdateServiceLoading: Sendable {
    /// Sends a request and returns the complete response body.
    ///
    /// - Parameters:
    ///   - request: The request to send.
    ///   - maximumBodySize: The largest response body the SDK accepts, in bytes.
    /// - Returns: The response body and the HTTP response.
    /// - Throws: ``UpdateServiceLoadingError/responseTooLarge`` when the body exceeds `maximumBodySize`,
    ///   `CancellationError` when cancelled, or any other error when the server cannot be reached.
    func response(for request: URLRequest, maximumBodySize: Int) async throws -> (
        Data, HTTPURLResponse
    )
}

/// An error an ``UpdateServiceLoading`` loader reports.
public enum UpdateServiceLoadingError: Error, Equatable, Sendable {
    /// The response body exceeded the size the SDK accepts.
    case responseTooLarge
    /// The response was not an HTTP response, or tried to redirect.
    case invalidResponse
}
