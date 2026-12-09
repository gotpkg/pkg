import Foundation

/// The pkg connection link: `pkg-server://connect?origin=<percent-encoded origin>&protocol=1`.
enum PkgLink {
    static func connect(origin: ServerOrigin?) -> URL {
        var components = URLComponents()
        components.scheme = "pkg-server"
        components.host = "connect"
        var query: [URLQueryItem] = []
        if let origin {
            query.append(
                URLQueryItem(name: "origin", value: percentEncoded(origin.url.absoluteString))
            )
        }
        query.append(URLQueryItem(name: "protocol", value: "1"))
        components.percentEncodedQueryItems = query
        // A fixed scheme and host with percent-encoded query values always form a valid URL.
        return components.url!
    }

    private static func percentEncoded(_ value: String) -> String {
        let unreserved = CharacterSet(
            charactersIn: "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-._~"
        )
        // Percent-encoding with an ASCII character set succeeds for every string.
        return value.addingPercentEncoding(withAllowedCharacters: unreserved)!
    }
}
