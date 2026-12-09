import Foundation

/// The server protocol versions this build of pkg speaks.
public enum ServerProtocol {
    public static let supportedVersions: Set<Int> = [1]
    /// pkg's URL scheme, fixed across builds: connection links and the OAuth callback use it.
    public static let urlScheme = "pkg-server"
}

/// `pkg-server://connect?origin=<https origin>&protocol=<version>`: a link that names a server, from
/// the server's website or from an app embedding `PkgAppUpdates`. Without `origin` it only asks
/// pkg to open. It never carries a credential, so a link with any other parameter is refused.
public struct ConnectionLink: Equatable, Sendable {
    public let origin: ServerOrigin?
    public let protocolVersion: Int

    public init(_ url: URL) throws(ConnectionLinkError) {
        guard url.scheme?.lowercased() == ServerProtocol.urlScheme, url.host() == "connect",
            url.path().isEmpty || url.path() == "/"
        else { throw .notAConnectionLink }
        let items = URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems ?? []
        if let unexpected = items.first(where: { !["origin", "protocol"].contains($0.name) }) {
            throw .unexpectedParameter(unexpected.name)
        }
        let origins = items.filter { $0.name == "origin" }
        let protocols = items.filter { $0.name == "protocol" }
        guard origins.count <= 1, protocols.count == 1, let text = protocols[0].value,
            let version = Int(text)
        else { throw .missingParameter }
        guard ServerProtocol.supportedVersions.contains(version) else {
            throw .unsupportedProtocol(version)
        }
        protocolVersion = version
        guard let item = origins.first else {
            origin = nil
            return
        }
        do {
            origin = try ServerOrigin(item.value ?? "")
        } catch {
            throw .invalidOrigin(error)
        }
    }
}

public enum ConnectionLinkError: Error, Equatable, Sendable {
    /// Not a `pkg-server://connect` URL.
    case notAConnectionLink
    /// A parameter other than `origin` and `protocol`, such as a credential.
    case unexpectedParameter(String)
    /// `protocol` is missing, `origin` or `protocol` is repeated, or `protocol` is not a number.
    case missingParameter
    case invalidOrigin(ServerOriginError)
    /// A server protocol version this build of pkg does not speak.
    case unsupportedProtocol(Int)
}
