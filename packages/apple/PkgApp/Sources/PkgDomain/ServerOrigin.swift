import Foundation

/// A server's canonical HTTPS origin: `https`, a host and an optional port, and nothing else.
///
/// The scheme and host are lowercased and port 443 is dropped, so two spellings of one server
/// compare equal.
public struct ServerOrigin: Hashable, Sendable, CustomStringConvertible {
    /// `https://host[:port]`, without a trailing slash.
    public let url: URL

    /// An exact origin, as a connection link or a discovery document states it. A path other than
    /// `/`, a query, a fragment, a user or a password makes it invalid.
    public init(_ text: String) throws(ServerOriginError) {
        guard let components = URLComponents(string: text), components.host != nil else {
            throw .malformed
        }
        guard components.path.isEmpty || components.path == "/", components.query == nil,
            components.fragment == nil
        else { throw .notAnOrigin }
        self = try Self(components)
    }

    /// The origin of a URL a person typed. A missing scheme means `https`; a path, query or
    /// fragment is dropped, since only the origin matters.
    public static func typed(_ text: String) throws(ServerOriginError) -> Self {
        let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
        let withScheme = trimmed.contains("://") ? trimmed : "https://\(trimmed)"
        guard let components = URLComponents(string: withScheme), components.host != nil else {
            throw .malformed
        }
        return try Self(components)
    }

    private init(_ components: URLComponents) throws(ServerOriginError) {
        guard components.scheme?.lowercased() == "https" else { throw .notHTTPS }
        guard components.user == nil, components.password == nil else {
            throw .credentialsNotAllowed
        }
        guard let host = components.host?.lowercased(), !host.isEmpty else { throw .malformed }
        var origin = URLComponents()
        origin.scheme = "https"
        origin.host = host
        origin.port = components.port == 443 ? nil : components.port
        guard let url = origin.url else { throw .malformed }
        self.url = url
    }

    public var description: String { url.absoluteString }

    /// The host, for showing which service pkg trusts.
    public var host: String { url.host() ?? "" }

    /// The server's API base, `<origin>/api`.
    public var api: URL { url.appending(path: "api") }

    /// Whether `url` is an `https` URL on this origin.
    public func contains(_ url: URL) -> Bool {
        (try? Self(url: url)) == self
    }

    private init(url: URL) throws(ServerOriginError) {
        guard let components = URLComponents(url: url, resolvingAgainstBaseURL: false) else {
            throw .malformed
        }
        try self.init(components)
    }
}

extension ServerOrigin: Codable {
    public init(from decoder: any Decoder) throws {
        let text = try decoder.singleValueContainer().decode(String.self)
        self = try Self(text)
    }

    public func encode(to encoder: any Encoder) throws {
        var container = encoder.singleValueContainer()
        try container.encode(description)
    }
}

/// Why a string is not a server origin.
public enum ServerOriginError: Error, Equatable, Sendable {
    case malformed
    /// pkg trusts only `https` origins.
    case notHTTPS
    /// A user name or password in the URL.
    case credentialsNotAllowed
    /// A path, query or fragment where only an origin belongs.
    case notAnOrigin
}
