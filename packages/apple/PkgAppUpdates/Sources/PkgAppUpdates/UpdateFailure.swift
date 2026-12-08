import Foundation

/// Why a request to the store failed.
public enum UpdateFailure: Error, Equatable, Sendable {
    /// The store could not be reached.
    case connectionFailed

    /// The response was larger than 256 KiB.
    case responseTooLarge

    /// The response was not valid JSON of the documented shape: a member was missing, mistyped, or duplicated, or an
    /// offered release was not newer than the running build.
    case invalidResponse

    /// The store is busy or unavailable. When it said when to retry, the SDK sends it nothing before that time.
    case serviceUnavailable(retryAfter: Date?)

    /// The store answered with a status the SDK does not expect, with its problem `code` when it sent one.
    case unexpectedResponse(statusCode: Int, problemCode: String?)

    /// The store answered with an outcome this release of the SDK does not recognize.
    case unsupportedOutcome(String)
}
