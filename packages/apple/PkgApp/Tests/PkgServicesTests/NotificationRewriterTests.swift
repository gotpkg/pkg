import Foundation
import PkgDomain
import Synchronization
import Testing
import UIKit
import UserNotifications

@testable import PkgServices

/// Sealed by server-core's `sealNotificationDetails` for https://server.example, app1 and art1,
/// under the key 1...32 with nonce bytes of 7.
private let sealed =
    "BwcHBwcHBwcHBwcHkeFHMgaOVtJ0N0gBEFC0r9awKby+PO3+0IzjIAgiBzgboHw/dmmvhzUi6rx4YnR8h1U2VgaM5s5DVLhILmSqwXWDa7vpfL8HpMc3oVxlf60NUqKa0d+R6FSYbQpw2kGoZIB1LFbuIfgCsZ/TEbQIKYp8"

private struct StubSecrets: NotificationSecrets {
    var key: NotificationContentKey?
    var token: String?

    func notificationContentKey(for origin: ServerOrigin) throws -> NotificationContentKey? {
        origin.description == "https://server.example" ? key : nil
    }

    func accessToken(origin: ServerOrigin, clientInstallationID: String) -> String? {
        clientInstallationID == key?.clientInstallationID ? token : nil
    }
}

private func notification(origin: String = "https://server.example") -> UNNotificationContent {
    let content = UNMutableNotificationContent()
    content.title = "New build"
    content.body = "A new build is available. Open pkg to see it."
    content.userInfo = [
        "pkg": ["origin": origin, "app": "app1", "artifact": "art1", "sealed": sealed]
    ]
    return content
}

private let key = NotificationContentKey(
    key: Data((1...32).map { UInt8($0) }),
    clientInstallationID: "client-1"
)

@Suite("Notification rewriting")
struct NotificationRewriterTests {
    @Test("sealed details replace the generic alert, and one app's notifications share a thread")
    func rewrites() throws {
        let rewriter = NotificationRewriter(secrets: StubSecrets(key: key)) { _, _ in nil }
        let rewritten = try #require(rewriter.details(of: notification()))

        #expect(rewritten.content.title == "Boxie 2.4 (418)")
        #expect(rewritten.content.body == "Boxes open straight to the newest photos.")
        #expect(rewritten.content.threadIdentifier == "app1")
    }

    @Test("without a content key for the server, the generic alert stays")
    func noKey() {
        #expect(NotificationRewriter(secrets: StubSecrets()).details(of: notification()) == nil)
        #expect(
            NotificationRewriter(secrets: StubSecrets(key: key))
                .details(of: notification(origin: "https://other.example")) == nil
        )
    }

    @Test("the artwork is asked for once with the stored access token and attached")
    func artwork() async throws {
        let asked = Mutex<[String]>([])
        let png = UIGraphicsImageRenderer(size: CGSize(width: 4, height: 4)).pngData { context in
            UIColor.yellow.setFill()
            context.fill(CGRect(x: 0, y: 0, width: 4, height: 4))
        }
        let rewriter = NotificationRewriter(secrets: StubSecrets(key: key, token: "pkga_1")) {
            reference,
            token in
            asked.withLock { $0.append("\(reference.appID) \(token)") }
            return png
        }
        let rewritten = try #require(rewriter.details(of: notification()))
        await rewriter.addArtwork(to: rewritten)

        #expect(asked.withLock { $0 } == ["app1 pkga_1"])
        #expect(rewritten.content.attachments.map(\.identifier) == ["artwork"])
    }

    @Test("without an access token, or when the server refuses it, there is no artwork")
    func noArtwork() async throws {
        let asked = Mutex(0)
        let untokened = NotificationRewriter(secrets: StubSecrets(key: key)) { _, _ in
            asked.withLock { $0 += 1 }
            return nil
        }
        let first = try #require(untokened.details(of: notification()))
        await untokened.addArtwork(to: first)
        #expect(asked.withLock { $0 } == 0)
        #expect(first.content.attachments.isEmpty)

        let refused = NotificationRewriter(secrets: StubSecrets(key: key, token: "pkga_1")) {
            _,
            _ in
            nil
        }
        let second = try #require(refused.details(of: notification()))
        await refused.addArtwork(to: second)
        #expect(second.content.attachments.isEmpty)
    }
}
