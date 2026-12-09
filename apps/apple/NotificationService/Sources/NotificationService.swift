import Foundation
import PkgServices
import Synchronization
import UserNotifications

/// Shows a new-build notification's sealed details in place of the server's generic alert, with
/// `NotificationRewriter`, which the PkgServices tests cover.
final class NotificationService: UNNotificationServiceExtension {
    private let delivery = Mutex<Delivery?>(nil)
    private let artwork = Mutex<Task<Void, Never>?>(nil)

    override func didReceive(
        _ request: UNNotificationRequest,
        withContentHandler contentHandler: @escaping (UNNotificationContent) -> Void
    ) {
        let group = Bundle.main.object(forInfoDictionaryKey: "PkgKeychainGroup") as? String
        let rewriter = NotificationRewriter(secrets: KeychainSecrets(accessGroup: group))
        guard let rewritten = rewriter.details(of: request.content) else {
            return contentHandler(request.content)
        }
        let delivery = Delivery(content: rewritten.content, handler: contentHandler)
        self.delivery.withLock { $0 = delivery }
        artwork.withLock {
            $0 = Task {
                await rewriter.addArtwork(to: rewritten)
                delivery.deliver()
            }
        }
    }

    /// Out of time: show the details without the artwork.
    override func serviceExtensionTimeWillExpire() {
        artwork.withLock { $0?.cancel() }
        delivery.withLock { $0?.deliver() }
    }
}

/// The rewritten content and its handler, which iOS must be given exactly once.
private final class Delivery: Sendable {
    private struct State: @unchecked Sendable {
        let content: UNNotificationContent
        var handler: ((UNNotificationContent) -> Void)?
    }

    private let state: Mutex<State>

    init(content: UNNotificationContent, handler: @escaping (UNNotificationContent) -> Void) {
        state = Mutex(State(content: content, handler: handler))
    }

    func deliver() {
        let (content, handler) = state.withLock { state in
            defer { state.handler = nil }
            return (state.content, state.handler)
        }
        handler?(content)
    }
}
