import Foundation

/// A server's canonical origin: `https`, or `http` for a loopback development server, with a host and an optional
/// non-default port.
struct ServerOrigin: Equatable, Sendable {
    let url: URL

    init?(_ url: URL) {
        self.init(string: url.absoluteString)
    }

    init?(string: String) {
        guard let components = URLComponents(string: string),
            let scheme = components.scheme?.lowercased(),
            let host = components.host?.lowercased(), !host.isEmpty,
            components.user == nil, components.password == nil,
            components.query == nil, components.fragment == nil,
            components.path.isEmpty || components.path == "/",
            scheme == "https" || (scheme == "http" && Self.isLoopback(host))
        else {
            return nil
        }
        var canonical = URLComponents()
        canonical.scheme = scheme
        canonical.host = host
        canonical.port = components.port == Self.defaultPort(for: scheme) ? nil : components.port
        guard let url = canonical.url else {
            return nil
        }
        self.url = url
    }

    func endpoint(_ path: String) -> URL {
        url.appending(path: path)
    }

    private static func defaultPort(for scheme: String) -> Int {
        scheme == "https" ? 443 : 80
    }

    private static func isLoopback(_ host: String) -> Bool {
        host == "localhost" || host == "127.0.0.1" || host == "[::1]" || host == "::1"
    }
}
