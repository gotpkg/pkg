import Foundation
import PkgDomain
import PkgFeature
import Synchronization

/// A server API that answers from configured values, records every call, and fails the
/// operations told to.
public final class FakeServerAPI: ServerAPI {
    public enum Operation: Hashable, Sendable {
        case me, updateName, uploadImage, deleteImage, memberImage
        case apps, app, artwork, releases, requestInstallation, installations, deleteInstallation
        case issueUpdateCredential, revokeFoundUpdateCredential, subscribeToPush
        case unsubscribeFromPush, deleteClient
    }

    public struct State: Sendable {
        public var calls: [(Operation, String)] = []
        public var failures: [Operation: ServerAPIError] = [:]
        public var member = Fixtures.member
        public var image = Data([0xFF, 0xD8])
        public var appPages: [String: Page<CatalogApp>] = [:]
        public var apps: [String: CatalogApp] = [:]
        public var releasePages: [String: Page<Artifact>] = [:]
        /// One app's first page of builds, ahead of ``releasePages``.
        public var appReleases: [String: Page<Artifact>] = [:]
        public var artworks: [String: Data] = [:]
        public var installationPages: [String: Page<ReportedInstallation>] = [:]
        public var grant: InstallationGrant?
        public var origin = Fixtures.origin()
        public var credentialLifetime: TimeInterval = 30 * 86_400
        public var isInvalidated = false
    }

    public let state = Mutex(State())

    public init(origin: ServerOrigin = Fixtures.origin()) {
        state.withLock { $0.origin = origin }
    }

    public func configure(_ change: (inout State) -> Void) {
        state.withLock { change(&$0) }
    }

    public func fail(_ operation: Operation, with error: ServerAPIError) {
        state.withLock { $0.failures[operation] = error }
    }

    /// The argument of every call of `operation`, in order.
    public func arguments(of operation: Operation) -> [String] {
        state.withLock { $0.calls.filter { $0.0 == operation }.map(\.1) }
    }

    public var isInvalidated: Bool { state.withLock { $0.isInvalidated } }

    private func record<T>(
        _ operation: Operation,
        _ argument: String = "",
        _ answer: (State) throws -> T
    ) throws -> T {
        try state.withLock { state in
            guard !state.isInvalidated else {
                throw ServerAPIError.unexpectedResponse("called after invalidate()")
            }
            state.calls.append((operation, argument))
            if let failure = state.failures[operation] { throw failure }
            return try answer(state)
        }
    }

    private static func missing(_ what: String) -> ServerAPIError {
        .problem(code: "resource.not-found", status: 404, detail: "no \(what) configured")
    }

    public func me() async throws -> Member { try record(.me) { $0.member } }

    public func updateName(_ name: String) async throws -> Member {
        try record(.updateName, name) { state in
            let m = state.member
            return Member(
                id: m.id,
                email: m.email,
                name: name,
                initials: String(name.prefix(1)),
                hasImage: m.hasImage,
                isAdministrator: m.isAdministrator
            )
        }
    }

    public func uploadImage(jpeg: Data) async throws -> Member {
        try record(.uploadImage, "\(jpeg.count)") { state in
            let m = state.member
            return Member(
                id: m.id,
                email: m.email,
                name: m.name,
                initials: m.initials,
                hasImage: true,
                isAdministrator: m.isAdministrator
            )
        }
    }

    public func deleteImage() async throws -> Member {
        try record(.deleteImage) { state in
            let m = state.member
            return Member(
                id: m.id,
                email: m.email,
                name: m.name,
                initials: m.initials,
                hasImage: false,
                isAdministrator: m.isAdministrator
            )
        }
    }

    public func memberImage(_ memberID: String) async throws -> Data {
        try record(.memberImage, memberID) { $0.image }
    }

    public func apps(after cursor: String?) async throws -> Page<CatalogApp> {
        try record(.apps, cursor ?? "") { state in
            guard let page = state.appPages[cursor ?? ""] else { throw Self.missing("page") }
            return page
        }
    }

    public func app(_ appID: String) async throws -> CatalogApp {
        try record(.app, appID) { state in
            guard let app = state.apps[appID] else { throw Self.missing("app") }
            return app
        }
    }

    public func artwork(of appID: String) async throws -> Data {
        try record(.artwork, appID) { state in
            guard let artwork = state.artworks[appID] else { throw Self.missing("artwork") }
            return artwork
        }
    }

    public func releases(of appID: String, after cursor: String?) async throws -> Page<Artifact> {
        try record(.releases, appID) { state in
            if cursor == nil, let page = state.appReleases[appID] { return page }
            guard let page = state.releasePages[cursor ?? ""] else { throw Self.missing("page") }
            return page
        }
    }

    public func requestInstallation(of artifactID: String) async throws -> InstallationGrant {
        try record(.requestInstallation, artifactID) { state in
            guard let grant = state.grant else { throw Self.missing("grant") }
            return grant
        }
    }

    public func installations(after cursor: String?) async throws -> Page<ReportedInstallation> {
        try record(.installations, cursor ?? "") { state in
            guard let page = state.installationPages[cursor ?? ""] else {
                throw Self.missing("page")
            }
            return page
        }
    }

    public func deleteInstallation(_ installationID: String) async throws {
        try record(.deleteInstallation, installationID) { _ in () }
    }

    public func issueUpdateCredential(client: String) async throws -> IssuedUpdateCredential {
        try record(.issueUpdateCredential, client) { state in
            let count = state.calls.count { $0.0 == .issueUpdateCredential }
            return IssuedUpdateCredential(
                origin: state.origin,
                protocolVersion: 1,
                credential: "pkgu_\(state.origin.host)_\(client)_\(count)",
                expiresAt: Fixtures.now.addingTimeInterval(state.credentialLifetime)
            )
        }
    }

    public func revokeFoundUpdateCredential(_ credential: String) async throws {
        try record(.revokeFoundUpdateCredential, credential) { _ in () }
    }

    public func subscribeToPush(
        client: String,
        token: String,
        environment: PushEnvironment,
        topic: String,
        contentKey: Data
    ) async throws {
        let arguments =
            "\(client) \(token) \(environment.rawValue) \(topic) \(contentKey.base64EncodedString())"
        try record(.subscribeToPush, arguments) { _ in () }
    }

    public func unsubscribeFromPush(client: String) async throws {
        try record(.unsubscribeFromPush, client) { _ in () }
    }

    public func deleteClient(_ client: String) async throws {
        try record(.deleteClient, client) { _ in () }
    }

    public func invalidate() {
        state.withLock { $0.isInvalidated = true }
    }
}
