import Foundation
import OpenAPIRuntime
import PkgDomain
import PkgFeature
import ServerOpenAPI

/// Builds one ``OpenAPIServer`` per signed-in connection, each with its own URL session.
public struct OpenAPIServerFactory: ServerAPIFactory {
    public init() {}

    public func makeAPI(for connection: ServerConnection, tokens: TokenSource) -> any ServerAPI {
        OpenAPIServer(origin: connection.origin, tokens: tokens)
    }
}

/// The server API over the client generated from `services/api/openapi.canonical.json`.
final class OpenAPIServer: ServerAPI {
    /// Profile images and artwork are at most a few megabytes.
    private static let maximumImageBytes = 4 * 1024 * 1024
    private static let pageSize = 50

    private let origin: ServerOrigin
    private let session: URLSession
    private let client: Client

    /// - Parameter transport: Replaces the URL session's transport, for tests.
    init(origin: ServerOrigin, tokens: TokenSource, transport: (any ClientTransport)? = nil) {
        self.origin = origin
        session = HTTPClients.session()
        client = HTTPClients.client(
            for: origin,
            transport: transport ?? HTTPClients.transport(session),
            middlewares: [BearerMiddleware(tokens: tokens)]
        )
    }

    func invalidate() {
        session.invalidateAndCancel()
    }

    func me() async throws -> Member {
        try await call("GET /me") {
            guard case .ok(let ok) = try await client.getMe() else { return nil }
            return Member(try ok.body.json)
        }
    }

    func updateName(_ name: String) async throws -> Member {
        try await call("PATCH /me") {
            let body = Operations.UpdateMe.Input.Body.applicationMergePatchJson(.init(name: name))
            guard case .ok(let ok) = try await client.updateMe(body: body) else { return nil }
            return Member(try ok.body.json)
        }
    }

    func uploadImage(jpeg: Data) async throws -> Member {
        try await call("PUT /me/image") {
            let body = Operations.PutMyImage.Input.Body.jpeg(HTTPBody(jpeg))
            guard case .ok(let ok) = try await client.putMyImage(body: body) else { return nil }
            return Member(try ok.body.json)
        }
    }

    func deleteImage() async throws -> Member {
        try await call("DELETE /me/image") {
            guard case .ok(let ok) = try await client.deleteMyImage() else { return nil }
            return Member(try ok.body.json)
        }
    }

    func memberImage(_ memberID: String) async throws -> Data {
        try await call("GET /members/{memberId}/image") {
            guard
                case .ok(let ok) = try await client.getMemberImage(path: .init(memberId: memberID))
            else { return nil }
            let body: HTTPBody =
                switch ok.body {
                case .jpeg(let body), .png(let body): body
                }
            return try await Data(collecting: body, upTo: Self.maximumImageBytes)
        }
    }

    func apps(after cursor: String?) async throws -> Page<CatalogApp> {
        try await call("GET /apps") {
            let query = Operations.ListApps.Input.Query(limit: Self.pageSize, cursor: cursor)
            guard case .ok(let ok) = try await client.listApps(query: query) else { return nil }
            let page = try ok.body.json
            return Page(items: page.items.map(CatalogApp.init), nextCursor: page.nextCursor)
        }
    }

    func app(_ appID: String) async throws -> CatalogApp {
        try await call("GET /apps/{appId}") {
            guard case .ok(let ok) = try await client.getApp(path: .init(appId: appID)) else {
                return nil
            }
            return CatalogApp(try ok.body.json)
        }
    }

    func artwork(of appID: String) async throws -> Data {
        try await call("GET /apps/{appId}/artwork") {
            guard case .ok(let ok) = try await client.getAppArtwork(path: .init(appId: appID))
            else { return nil }
            return try await Data(collecting: try ok.body.png, upTo: Self.maximumImageBytes)
        }
    }

    func releases(of appID: String, after cursor: String?) async throws -> Page<Artifact> {
        try await call("GET /apps/{appId}/releases") {
            guard
                case .ok(let ok) = try await client.listReleases(
                    path: .init(appId: appID),
                    query: .init(limit: Self.pageSize, cursor: cursor)
                )
            else { return nil }
            let page = try ok.body.json
            return Page(items: page.items.map(Artifact.init), nextCursor: page.nextCursor)
        }
    }

    func requestInstallation(of artifactID: String) async throws -> InstallationGrant {
        try await call("POST /artifacts/{artifactId}/installation-grants") {
            guard
                case .created(let created) = try await client.createInstallationGrant(
                    path: .init(artifactId: artifactID)
                )
            else { return nil }
            return try InstallationGrant(try created.body.json)
        }
    }

    func installations(after cursor: String?) async throws -> Page<ReportedInstallation> {
        try await call("GET /me/installations") {
            let query = Operations.ListMyInstallations.Input.Query(
                limit: Self.pageSize,
                cursor: cursor
            )
            guard case .ok(let ok) = try await client.listMyInstallations(query: query) else {
                return nil
            }
            let page = try ok.body.json
            return Page(
                items: page.items.map(ReportedInstallation.init),
                nextCursor: page.nextCursor
            )
        }
    }

    func deleteInstallation(_ installationID: String) async throws {
        try await call("DELETE /me/installations/{installationId}") { () async throws -> Void? in
            guard
                case .noContent = try await client.deleteMyInstallation(
                    path: .init(installationId: installationID)
                )
            else { return nil }
            return ()
        }
    }

    func issueUpdateCredential(client installation: String) async throws -> IssuedUpdateCredential {
        try await call("PUT /clients/{clientInstallationId}/update-credential") {
            guard
                case .ok(let ok) = try await client.issueUpdateCredential(
                    path: .init(clientInstallationId: installation)
                )
            else { return nil }
            return try IssuedUpdateCredential(try ok.body.json, expected: origin)
        }
    }

    func revokeFoundUpdateCredential(_ credential: String) async throws {
        try await call("POST /update-credentials/revocation") { () async throws -> Void? in
            guard
                case .noContent = try await client.revokeFoundUpdateCredential(
                    body: .json(.init(credential: credential))
                )
            else { return nil }
            return ()
        }
    }

    func subscribeToPush(
        client installation: String,
        token: String,
        environment: PushEnvironment,
        topic: String,
        contentKey: Data
    ) async throws {
        try await call("PUT /clients/{clientInstallationId}/push-subscription") {
            () async throws -> Void? in
            let body = Components.Schemas.PushSubscriptionPut(
                contentKey: contentKey.base64EncodedString(),
                environment: environment == .production ? .production : .development,
                token: token,
                topic: topic
            )
            guard
                case .ok = try await client.putPushSubscription(
                    path: .init(clientInstallationId: installation),
                    body: .json(body)
                )
            else { return nil }
            return ()
        }
    }

    func unsubscribeFromPush(client installation: String) async throws {
        try await call("DELETE /clients/{clientInstallationId}/push-subscription") {
            () async throws -> Void? in
            guard
                case .noContent = try await client.deletePushSubscription(
                    path: .init(clientInstallationId: installation)
                )
            else { return nil }
            return ()
        }
    }

    func deleteClient(_ installation: String) async throws {
        try await call("DELETE /clients/{clientInstallationId}") { () async throws -> Void? in
            guard
                case .noContent = try await client.deleteClient(
                    path: .init(clientInstallationId: installation)
                )
            else { return nil }
            return ()
        }
    }

    /// Runs one operation. `nil` from `body` means a response the contract does not list for
    /// success; errors are mapped to ``ServerAPIError``.
    private func call<T>(_ operation: String, _ body: () async throws -> T?) async throws -> T {
        let result: T?
        do {
            result = try await body()
        } catch {
            throw ClientErrors.map(error)
        }
        guard let result else {
            throw ServerAPIError.unexpectedResponse(
                "\(operation) answered with an undocumented response"
            )
        }
        return result
    }
}
