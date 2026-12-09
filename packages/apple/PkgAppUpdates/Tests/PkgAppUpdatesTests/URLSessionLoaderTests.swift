import Foundation
import Testing

@testable import PkgAppUpdates

@Suite("URLSession loader", .serialized, .timeLimit(.minutes(1)))
struct URLSessionLoaderTests {
    func loader(body: Data, headers: [String: String] = [:], statusCode: Int = 200)
        -> URLSessionUpdateServiceLoader
    {
        StubURLProtocol.reply = (statusCode, headers, body)
        let configuration = URLSessionConfiguration.ephemeral
        configuration.protocolClasses = [StubURLProtocol.self]
        return URLSessionUpdateServiceLoader(configuration: configuration)
    }

    func request() -> URLRequest {
        URLRequest(url: URL(string: "https://apps.example.com/api/updates/v1/check")!)
    }

    @Test("Returns a body within the limit")
    func returnsBody() async throws {
        let body = Data(repeating: 0x20, count: 1024)
        let (data, response) = try await loader(body: body).response(
            for: request(),
            maximumBodySize: 1024
        )
        #expect(data == body)
        #expect(response.statusCode == 200)
    }

    @Test("Stops reading a body over the limit, with or without a declared length")
    func rejectsOversizedBody() async throws {
        let body = Data(repeating: 0x20, count: 1025)
        await #expect(throws: UpdateServiceLoadingError.responseTooLarge) {
            try await loader(body: body).response(for: request(), maximumBodySize: 1024)
        }
        await #expect(throws: UpdateServiceLoadingError.responseTooLarge) {
            try await loader(body: body, headers: ["Content-Length": "1025"])
                .response(for: request(), maximumBodySize: 1024)
        }
    }
}

final class StubURLProtocol: URLProtocol {
    nonisolated(unsafe) static var reply: (Int, [String: String], Data) = (200, [:], Data())

    override class func canInit(with request: URLRequest) -> Bool {
        true
    }

    override class func canonicalRequest(for request: URLRequest) -> URLRequest {
        request
    }

    override func startLoading() {
        let (statusCode, headers, body) = Self.reply
        let response = HTTPURLResponse(
            url: request.url!,
            statusCode: statusCode,
            httpVersion: "HTTP/1.1",
            headerFields: headers
        )!
        client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
        client?.urlProtocol(self, didLoad: body)
        client?.urlProtocolDidFinishLoading(self)
    }

    override func stopLoading() {}
}
