import Foundation

/// Where an installation request for one build stands. pkg never knows that iOS installed an
/// app: the furthest state is that iOS accepted the request.
public enum HandoffState: Equatable, Sendable {
    case idle
    case requestingGrant(artifactID: String)
    /// iOS accepted the installation URL at this time; the person confirms in iOS.
    case requested(artifactID: String, at: Date)
    case failed(artifactID: String, HandoffFailure)

    public var artifactID: String? {
        switch self {
        case .idle: nil
        case .requestingGrant(let id), .requested(let id, _), .failed(let id, _): id
        }
    }
}

/// Why an installation request did not reach iOS. None of them deletes the installed app.
public enum HandoffFailure: Equatable, Sendable {
    /// iOS cannot open `itms-services` URLs here; Screen Time may be blocking app installation.
    case handlerUnavailable
    /// The grant expired before pkg could hand it over; requesting again makes a new one.
    case grantExpired
    /// The server no longer offers this build: withdrawn, or its profile expired.
    case buildUnavailable
    case offline
    case sessionEnded
    /// The server's answer didn't match what this version of pkg understands.
    case incompatible
    case failed(String)
}
