import Foundation
import PkgDomain

/// Keeps the shared update item for a signed-in connection.
struct UpdateCredentialKeeper {
    enum Outcome: Equatable {
        case written
        /// The new item is written, but a credential found in the old one was not revoked.
        case foundNotRevoked(expiresAt: Date)
    }

    let items: any SharedUpdateItemStoring

    /// After a fresh sign-in: issues a credential for the new client installation, replaces
    /// whatever item is there, then revokes a found credential at the server that issued it.
    /// pkg can only revoke at the server it is signed in to.
    func establish(for connection: ServerConnection, api: any ServerAPI) async throws -> Outcome {
        let found = try? items.read()
        try items.write(
            try await api.issueUpdateCredential(client: connection.clientInstallationID).item
        )
        guard let found else { return .written }
        guard found.origin == connection.origin else {
            return .foundNotRevoked(expiresAt: found.expiresAt)
        }
        do {
            try await api.revokeFoundUpdateCredential(found.credential)
            return .written
        } catch {
            return .foundNotRevoked(expiresAt: found.expiresAt)
        }
    }

    /// While active: rotates the credential when the item is missing, names another server, or
    /// expires within ``SharedUpdateItem/renewalWindow``. The server keeps the previous credential
    /// valid for a short overlap, so pkg does not revoke it.
    func renewIfNeeded(
        for connection: ServerConnection,
        api: any ServerAPI,
        at now: Date
    ) async throws {
        if let item = try items.read(), !item.needsRenewal(signedInTo: connection.origin, at: now) {
            return
        }
        try items.write(
            try await api.issueUpdateCredential(client: connection.clientInstallationID).item
        )
    }
}
