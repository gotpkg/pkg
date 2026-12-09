import Foundation

@testable import PkgAppUpdates

/// A scripted reply to one request.
struct StubReply: Sendable {
    var statusCode: Int
    var body: Data
    var headers: [String: String] = [:]

    static func json(_ body: String, statusCode: Int = 200) -> StubReply {
        StubReply(
            statusCode: statusCode,
            body: Data(body.utf8),
            headers: ["Content-Type": "application/json"]
        )
    }

    static func problem(_ code: String, statusCode: Int) -> StubReply {
        StubReply(
            statusCode: statusCode,
            body: Data(
                #"{"type":"about:blank","title":"Refused","status":\#(statusCode),"code":"\#(code)"}"#
                    .utf8
            ),
            headers: ["Content-Type": "application/problem+json"]
        )
    }

    static func noContent() -> StubReply {
        StubReply(statusCode: 204, body: Data())
    }
}

/// One request the loader received; held until the test replies when no automatic reply applies.
final class StubCall: @unchecked Sendable {
    let request: URLRequest
    let cancelled = EventCounter()

    private let lock = NSLock()
    private var continuation: CheckedContinuation<StubReply, any Error>?
    private var outcome: Result<StubReply, any Error>?

    init(request: URLRequest) {
        self.request = request
    }

    var path: String {
        request.url?.path ?? ""
    }

    var jsonBody: [String: String] {
        guard let body = request.httpBody,
            let object = try? JSONSerialization.jsonObject(with: body) as? [String: String]
        else {
            return [:]
        }
        return object
    }

    func reply(_ reply: StubReply) {
        complete(.success(reply))
    }

    func fail(_ error: any Error) {
        complete(.failure(error))
    }

    func awaitReply(ignoringCancellation: Bool) async throws -> StubReply {
        try await withTaskCancellationHandler {
            try await withCheckedThrowingContinuation { continuation in
                let ready = lock.withLock { () -> Result<StubReply, any Error>? in
                    if let outcome { return outcome }
                    self.continuation = continuation
                    return nil
                }
                if let ready {
                    continuation.resume(with: ready)
                }
            }
        } onCancel: {
            cancelled.increment()
            if !ignoringCancellation {
                complete(.failure(CancellationError()))
            }
        }
    }

    private func complete(_ result: Result<StubReply, any Error>) {
        let waiting = lock.withLock { () -> CheckedContinuation<StubReply, any Error>? in
            guard outcome == nil else { return nil }
            outcome = result
            defer { continuation = nil }
            return continuation
        }
        waiting?.resume(with: result)
    }
}

/// A loader that records requests and replies through a script or the test.
final class StubLoader: UpdateServiceLoading, @unchecked Sendable {
    let received = EventCounter()

    private let lock = NSLock()
    private var calls: [StubCall] = []
    private var script: @Sendable (URLRequest) -> StubReply? = { _ in nil }
    private var cancellationIsIgnored = false

    /// Replies immediately to requests the script answers; holds the others for the test.
    func script(_ script: @escaping @Sendable (URLRequest) -> StubReply?) {
        lock.withLock { self.script = script }
    }

    /// Makes held requests keep waiting after cancellation, like a server that answers late.
    func ignoreCancellation() {
        lock.withLock { cancellationIsIgnored = true }
    }

    var allCalls: [StubCall] {
        lock.withLock { calls }
    }

    func calls(to endpoint: String) -> [StubCall] {
        allCalls.filter { $0.path.hasSuffix("/api/updates/v1/\(endpoint)") }
    }

    /// Waits for the request at `index`, counting from zero.
    func call(_ index: Int) async throws -> StubCall {
        try await received.wait(untilAtLeast: index + 1)
        return allCalls[index]
    }

    func response(for request: URLRequest, maximumBodySize: Int) async throws -> (
        Data, HTTPURLResponse
    ) {
        let call = StubCall(request: request)
        let (script, ignoresCancellation) = lock.withLock {
            calls.append(call)
            return (self.script, cancellationIsIgnored)
        }
        received.increment()
        let scripted = script(request)
        let reply: StubReply
        if let scripted {
            reply = scripted
        } else {
            reply = try await call.awaitReply(ignoringCancellation: ignoresCancellation)
        }
        let response = HTTPURLResponse(
            url: request.url!,
            statusCode: reply.statusCode,
            httpVersion: "HTTP/1.1",
            headerFields: reply.headers
        )!
        return (reply.body, response)
    }
}
