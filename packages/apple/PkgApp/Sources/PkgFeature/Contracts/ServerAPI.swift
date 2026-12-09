import Foundation
import PkgDomain

/// The server's API for one signed-in connection, authorized with its OAuth access token.
///
/// Calls throw ``ServerAPIError``. A cancelled call may throw `CancellationError`.
public protocol ServerAPI: Sendable {
    func me() async throws -> Member
    func updateName(_ name: String) async throws -> Member
    /// Replaces the profile image with a square JPEG within the server's limits.
    func uploadImage(jpeg: Data) async throws -> Member
    func deleteImage() async throws -> Member
    func memberImage(_ memberID: String) async throws -> Data

    func apps(after cursor: String?) async throws -> Page<CatalogApp>
    func app(_ appID: String) async throws -> CatalogApp
    func artwork(of appID: String) async throws -> Data
    func releases(of appID: String, after cursor: String?) async throws -> Page<Artifact>
    /// Creates a grant for one artifact; the server records an installation request.
    func requestInstallation(of artifactID: String) async throws -> InstallationGrant
    func installations(after cursor: String?) async throws -> Page<ReportedInstallation>
    func deleteInstallation(_ installationID: String) async throws

    func issueUpdateCredential(client: String) async throws -> IssuedUpdateCredential
    /// Revokes an update credential pkg found in the shared item from an earlier installation.
    func revokeFoundUpdateCredential(_ credential: String) async throws
    /// - Parameter contentKey: The key the server seals each notification's details with.
    func subscribeToPush(
        client: String,
        token: String,
        environment: PushEnvironment,
        topic: String,
        contentKey: Data
    ) async throws
    func unsubscribeFromPush(client: String) async throws
    /// Revokes everything the client installation holds: its update credential and push
    /// subscription.
    func deleteClient(_ client: String) async throws

    /// Ends this client's URL session. Later calls fail.
    func invalidate()
}

public enum ServerAPIError: Error, Equatable, Sendable {
    /// The server answered with problem details and this stable `code`.
    case problem(code: String, status: Int, detail: String)
    /// The server no longer accepts this connection's credentials; sign in again.
    case sessionEnded
    /// The server could not be reached.
    case offline
    /// The server's answer did not match the contract.
    case unexpectedResponse(String)

    /// The problem code, when the server sent one.
    public var code: String? {
        if case .problem(let code, _, _) = self { code } else { nil }
    }
}
