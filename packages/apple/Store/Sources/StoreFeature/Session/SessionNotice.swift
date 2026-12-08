import Foundation
import StoreDomain

/// Something a session operation needs the person to know. The session keeps the latest one
/// until the person dismisses it.
public enum SessionNotice: Equatable, Sendable {
    /// pkg refused an OAuth callback; nothing changed.
    case callbackRejected(CallbackRejection)
    /// A connection link was refused; nothing changed.
    case linkRefused(ConnectionLinkError)
    case signInFailed(String)
    /// pkg removed the connection from this iPhone but could not confirm that the store revoked
    /// its access.
    case revocationUnconfirmed(storeName: String)
    /// The store stopped accepting this connection's credentials.
    case sessionEnded(storeName: String)
    /// pkg replaced an update credential it found in the shared item but could not revoke it.
    case previousCredentialNotRevoked(expiresAt: Date)
    /// pkg could not get or keep a shared update credential; it retries when it becomes active.
    case sharedItemUnavailable
    /// The keychain refused to store or remove one of pkg's items.
    case keychainFailed
}
