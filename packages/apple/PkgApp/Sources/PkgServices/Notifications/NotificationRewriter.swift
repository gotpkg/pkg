import Foundation
import PkgDomain
import UserNotifications

/// What pkg's notification service extension reads from pkg's private keychain group.
public protocol NotificationSecrets: Sendable {
    func notificationContentKey(for origin: ServerOrigin) throws -> NotificationContentKey?
    func accessToken(origin: ServerOrigin, clientInstallationID: String) -> String?
}

extension KeychainSecrets: NotificationSecrets {}

/// Rewrites a new-build notification with its sealed details, "Boxie 2.4 (418)" over the notes'
/// first line, then adds the app's artwork when the stored access token still works. pkg's
/// notification service extension runs it; apps/apple/README.md is the contract.
public struct NotificationRewriter: Sendable {
    /// The artwork of an app, asked for once with an access token.
    public typealias Artwork =
        @Sendable (NotificationReference, _ accessToken: String) async -> Data?

    private let secrets: any NotificationSecrets
    private let artwork: Artwork

    public init(secrets: any NotificationSecrets, artwork: @escaping Artwork = Self.fetchArtwork) {
        self.secrets = secrets
        self.artwork = artwork
    }

    /// A notification whose details opened, and what the artwork needs.
    public struct Rewritten: @unchecked Sendable {
        public let content: UNMutableNotificationContent
        let reference: NotificationReference
        let accessToken: String?
    }

    /// The notification with its details in place of the generic alert, or `nil` when there is
    /// no content key for its server or the details do not open, so the generic alert stays.
    public func details(of content: UNNotificationContent) -> Rewritten? {
        let userInfo = content.userInfo
        guard let reference = NotificationReference(userInfo: userInfo),
            let key = try? secrets.notificationContentKey(for: reference.origin),
            let details = NotificationDetails(userInfo: userInfo, key: key.key),
            let rewritten = content.mutableCopy() as? UNMutableNotificationContent
        else { return nil }
        rewritten.title = details.title
        rewritten.body = details.body
        rewritten.threadIdentifier = reference.appID
        return Rewritten(
            content: rewritten,
            reference: reference,
            accessToken: secrets.accessToken(
                origin: reference.origin,
                clientInstallationID: key.clientInstallationID
            )
        )
    }

    /// Attaches the app's artwork when the server gives it for the stored access token; never
    /// refreshes a token.
    public func addArtwork(to rewritten: Rewritten) async {
        guard let token = rewritten.accessToken,
            let image = await artwork(rewritten.reference, token)
        else { return }
        let file = FileManager.default.temporaryDirectory.appending(
            path: "\(UUID().uuidString).png"
        )
        guard (try? image.write(to: file)) != nil,
            let attachment = try? UNNotificationAttachment(identifier: "artwork", url: file)
        else { return }
        rewritten.content.attachments = [attachment]
    }

    /// `GET <origin>/api/apps/{appId}/artwork` with the access token; the server answers PNG.
    public static let fetchArtwork: Artwork = { reference, token in
        var request = URLRequest(
            url: reference.origin.url.appending(path: "api/apps/\(reference.appID)/artwork")
        )
        request.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
        request.timeoutInterval = 10
        let session = URLSession(configuration: .ephemeral)
        defer { session.finishTasksAndInvalidate() }
        guard let (data, response) = try? await session.data(for: request),
            let http = response as? HTTPURLResponse, http.statusCode == 200,
            http.mimeType == "image/png"
        else { return nil }
        return data
    }
}
