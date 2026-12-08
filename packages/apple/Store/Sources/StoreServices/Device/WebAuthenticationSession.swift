import AuthenticationServices
import StoreDomain
import StoreFeature
import UIKit

/// Sign-in in an ephemeral `ASWebAuthenticationSession`: it neither reads nor leaves website
/// cookies, and it ends at pkg's `pkg-store` callback.
@MainActor
public final class WebAuthenticationSession: NSObject, WebAuthenticating {
    private let anchor: @MainActor () -> ASPresentationAnchor
    private var session: ASWebAuthenticationSession?
    private var continuation: CheckedContinuation<URL, any Error>?

    /// - Parameter anchor: The window to present the browser over.
    public init(anchor: @escaping @MainActor () -> ASPresentationAnchor) {
        self.anchor = anchor
    }

    public func authenticate(at url: URL) async throws -> URL {
        cancel()
        return try await withCheckedThrowingContinuation { continuation in
            self.continuation = continuation
            let session = ASWebAuthenticationSession(
                url: url,
                callback: .customScheme(StoreProtocol.urlScheme)
            ) { [weak self] callback, error in
                MainActor.assumeIsolated {
                    self?.finish(callback.map { .success($0) } ?? .failure(Self.error(error)))
                }
            }
            session.prefersEphemeralWebBrowserSession = true
            session.presentationContextProvider = self
            self.session = session
            if !session.start() { finish(.failure(CancellationError())) }
        }
    }

    public func cancel() {
        session?.cancel()
        finish(.failure(CancellationError()))
    }

    private func finish(_ result: Result<URL, any Error>) {
        session = nil
        continuation?.resume(with: result)
        continuation = nil
    }

    private nonisolated static func error(_ error: (any Error)?) -> any Error {
        if let error = error as? ASWebAuthenticationSessionError, error.code == .canceledLogin {
            return CancellationError()
        }
        return error ?? CancellationError()
    }
}

extension WebAuthenticationSession: ASWebAuthenticationPresentationContextProviding {
    public func presentationAnchor(for session: ASWebAuthenticationSession) -> ASPresentationAnchor
    {
        anchor()
    }
}
