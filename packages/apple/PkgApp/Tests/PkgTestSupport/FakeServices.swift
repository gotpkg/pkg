import CoreGraphics
import Foundation
import PkgDomain
import PkgFeature
import Synchronization

/// Hands out one ``FakeServerAPI`` per connection, and remembers each with the tokens it got.
public final class FakeAPIFactory: ServerAPIFactory {
    public struct Made: Sendable {
        public let connection: ServerConnection
        public let api: FakeServerAPI
        public let tokens: TokenSource
    }

    private let made = Mutex<[Made]>([])
    private let configure: @Sendable (FakeServerAPI) -> Void

    public init(configure: @escaping @Sendable (FakeServerAPI) -> Void = { _ in }) {
        self.configure = configure
    }

    public var all: [Made] { made.withLock { $0 } }
    public var last: Made? { all.last }

    public func makeAPI(for connection: ServerConnection, tokens: TokenSource) -> any ServerAPI {
        let api = FakeServerAPI(origin: connection.origin)
        configure(api)
        made.withLock { $0.append(Made(connection: connection, api: api, tokens: tokens)) }
        return api
    }
}

/// A token endpoint that issues numbered tokens and records revocations.
public final class FakeTokenEndpoint: OAuthTokenEndpoint {
    public struct State: Sendable {
        public var exchanges: [(code: String, verifier: String, origin: ServerOrigin)] = []
        public var refreshes = 0
        public var revoked: [String] = []
        public var exchangeFailure: OAuthTokenError?
        public var refreshFailure: OAuthTokenError?
        public var revocationFailure: ServerAPIError?
    }

    public let state = Mutex(State())

    public init() {}

    public func exchange(code: String, for pending: PendingAuthorization) async throws -> TokenSet {
        try state.withLock { state in
            if let failure = state.exchangeFailure { throw failure }
            state.exchanges.append((code, pending.codeVerifier, pending.origin))
            let n = state.exchanges.count
            return TokenSet(
                accessToken: "access-\(pending.origin.host)-\(n)",
                refreshToken: "refresh-\(pending.origin.host)-\(n)"
            )
        }
    }

    public func refresh(_ tokens: TokenSet, with oauth: OAuthConfiguration) async throws -> TokenSet
    {
        try await Task.sleep(for: .milliseconds(10))
        return try state.withLock { state in
            if let failure = state.refreshFailure { throw failure }
            state.refreshes += 1
            return TokenSet(
                accessToken: "\(tokens.accessToken)+r\(state.refreshes)",
                refreshToken: "\(tokens.refreshToken)+r\(state.refreshes)"
            )
        }
    }

    public func revoke(refreshToken: String, with oauth: OAuthConfiguration) async throws {
        try state.withLock { state in
            if let failure = state.revocationFailure { throw failure }
            state.revoked.append(refreshToken)
        }
    }
}

/// The browser: it waits until the test completes it with a callback, cancels, or fails it.
@MainActor
public final class FakeWebAuthentication: WebAuthenticating {
    public private(set) var openedURLs: [URL] = []
    public private(set) var cancellations = 0
    /// Runs as the browser opens, where `ASWebAuthenticationSession` would present itself.
    public var whenOpened: (@MainActor () -> Void)?
    private var continuation: CheckedContinuation<URL, any Error>?

    public init() {}

    public var isOpen: Bool { continuation != nil }

    public func authenticate(at url: URL) async throws -> URL {
        openedURLs.append(url)
        whenOpened?()
        return try await withCheckedThrowingContinuation { continuation = $0 }
    }

    public func cancel() {
        cancellations += 1
        finish(.failure(CancellationError()))
    }

    /// Ends the browser with `url`, as `ASWebAuthenticationSession` does on its callback.
    public func complete(with url: URL) {
        finish(.success(url))
    }

    public func fail(with error: any Error) {
        finish(.failure(error))
    }

    private func finish(_ result: Result<URL, any Error>) {
        continuation?.resume(with: result)
        continuation = nil
    }
}

/// iOS's URL handling: accepts or refuses every URL, and records them.
@MainActor
public final class FakeURLHandoff: URLHandoff {
    public var accepts: Bool
    public private(set) var opened: [URL] = []

    public init(accepts: Bool = true) {
        self.accepts = accepts
    }

    public func open(_ url: URL) async -> Bool {
        opened.append(url)
        return accepts
    }
}

/// Discovery documents by origin.
public final class StubDiscovery: ServerDiscovering {
    private let documents: [ServerOrigin: ServerDiscovery]
    private let failure: (any Error & Sendable)?

    public init(_ documents: [ServerDiscovery] = [], failure: (any Error & Sendable)? = nil) {
        self.documents = Dictionary(uniqueKeysWithValues: documents.map { ($0.origin, $0) })
        self.failure = failure
    }

    public func discover(_ origin: ServerOrigin) async throws -> ServerDiscovery {
        if let failure { throw failure }
        guard let document = documents[origin] else { throw ServerAPIError.offline }
        return document
    }
}

@MainActor
public final class FakeNotificationAuthorization: NotificationAuthorizing {
    public var grants: Bool

    public init(grants: Bool = true) {
        self.grants = grants
    }

    public func requestAuthorization() async throws -> Bool { grants }
}

@MainActor
public final class FakePushRegistrar: PushRegistering {
    public let token: Data

    public init(token: Data = Data([0xAB, 0x01])) {
        self.token = token
    }

    public func register() async throws -> Data { token }
}

/// Encodes nothing real: the JPEG is the crop's side as text.
public struct FakeImageEncoder: ProfileImageEncoding {
    public init() {}

    public func uprightImage(from data: Data) throws -> CGImage {
        let context = CGContext(
            data: nil,
            width: 4,
            height: 4,
            bitsPerComponent: 8,
            bytesPerRow: 0,
            space: CGColorSpaceCreateDeviceRGB(),
            bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue
        )!
        return context.makeImage()!
    }

    public func jpeg(of image: CGImage, cropping crop: ProfileImageCrop) throws -> Data {
        Data("\(crop.outputSide)".utf8)
    }
}
