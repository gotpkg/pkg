import Foundation
import PkgDomain
import Testing

@Suite("Server origins")
struct ServerOriginTests {
    @Test(
        "exact origins are normalized",
        arguments: [
            ("https://Server.Example", "https://server.example"),
            ("https://server.example/", "https://server.example"),
            ("https://server.example:443", "https://server.example"),
            ("https://server.example:8443", "https://server.example:8443"),
        ]
    )
    func normalized(text: String, expected: String) throws {
        #expect(try ServerOrigin(text).description == expected)
    }

    @Test(
        "anything but an https origin is refused",
        arguments: [
            ("http://server.example", ServerOriginError.notHTTPS),
            ("ftp://server.example", .notHTTPS),
            ("https://user:secret@server.example", .credentialsNotAllowed),
            ("https://server.example/api", .notAnOrigin),
            ("https://server.example?token=1", .notAnOrigin),
            ("https://server.example#x", .notAnOrigin),
            ("server.example", .malformed),
        ]
    )
    func refused(text: String, error: ServerOriginError) {
        #expect(throws: error) { try ServerOrigin(text) }
    }

    @Test("typed URLs are reduced to their origin and default to https")
    func typed() throws {
        #expect(try ServerOrigin.typed(" server.example ").description == "https://server.example")
        #expect(
            try ServerOrigin.typed("https://Server.example/catalog?x=1").description
                == "https://server.example"
        )
        #expect(throws: ServerOriginError.notHTTPS) {
            try ServerOrigin.typed("http://server.example")
        }
        #expect(throws: ServerOriginError.credentialsNotAllowed) {
            try ServerOrigin.typed("https://a:b@server.example")
        }
    }

    @Test("an origin contains only https URLs on the same host and port")
    func contains() throws {
        let origin = try ServerOrigin("https://server.example")
        #expect(origin.contains(URL(string: "https://server.example/api/auth/oauth2/token")!))
        #expect(!origin.contains(URL(string: "https://evil.example/api/auth/oauth2/token")!))
        #expect(!origin.contains(URL(string: "http://server.example/token")!))
        #expect(!origin.contains(URL(string: "https://server.example:8443/token")!))
    }
}

@Suite("Connection links")
struct ConnectionLinkTests {
    @Test("a link names an origin and a protocol version")
    func valid() throws {
        let link = try ConnectionLink(
            URL(string: "pkg-server://connect?origin=https%3A%2F%2Fserver.example&protocol=1")!
        )
        #expect(link.origin == (try ServerOrigin("https://server.example")))
        #expect(link.protocolVersion == 1)
    }

    @Test("a link without an origin only opens pkg")
    func openOnly() throws {
        let link = try ConnectionLink(URL(string: "pkg-server://connect?protocol=1")!)
        #expect(link.origin == nil)
    }

    @Test(
        "malformed and credential-bearing links are refused",
        arguments: [
            (
                "pkg-server://connect?origin=https%3A%2F%2Fserver.example&protocol=1&token=abc",
                ConnectionLinkError.unexpectedParameter("token")
            ),
            ("pkg-server://connect?origin=https%3A%2F%2Fserver.example", .missingParameter),
            (
                "pkg-server://connect?origin=https%3A%2F%2Fa.example&origin=https%3A%2F%2Fb.example&protocol=1",
                .missingParameter
            ),
            (
                "pkg-server://connect?origin=http%3A%2F%2Fserver.example&protocol=1",
                .invalidOrigin(.notHTTPS)
            ),
            (
                "pkg-server://connect?origin=https%3A%2F%2Fserver.example&protocol=2",
                .unsupportedProtocol(2)
            ),
            ("pkg-server://oauth/callback?code=1", .notAConnectionLink),
            ("https://server.example/connect?protocol=1", .notAConnectionLink),
        ]
    )
    func refused(text: String, error: ConnectionLinkError) {
        #expect(throws: error) { try ConnectionLink(URL(string: text)!) }
    }
}

@Suite("Server discovery")
struct ServerDiscoveryTests {
    let origin = try! ServerOrigin("https://server.example")

    func oauth(
        host: String = "server.example",
        clientID: String = "pkg-ios",
        redirect: String = "pkg-server://oauth/callback"
    ) -> OAuthConfiguration {
        OAuthConfiguration(
            issuer: "https://\(host)/api/auth",
            authorizationEndpoint: URL(string: "https://\(host)/api/auth/oauth2/authorize")!,
            tokenEndpoint: URL(string: "https://\(host)/api/auth/oauth2/token")!,
            revocationEndpoint: URL(string: "https://\(host)/api/auth/oauth2/revoke")!,
            audience: "https://\(host)/api",
            scopes: ["server", "offline_access"],
            clientID: clientID,
            redirectURI: URL(string: redirect)!
        )
    }

    @Test("a server describing itself at the asked origin is accepted")
    func accepted() throws {
        let discovery = try ServerDiscovery(
            asked: origin,
            statedOrigin: "https://server.example",
            protocolVersions: [1],
            oauth: oauth()
        )
        #expect(discovery.origin == origin)
    }

    @Test("a server that names another origin is refused")
    func differentOrigin() {
        #expect(throws: DiscoveryError.differentOrigin) {
            try ServerDiscovery(
                asked: origin,
                statedOrigin: "https://other.example",
                protocolVersions: [1],
                oauth: oauth()
            )
        }
    }

    @Test("a server without a protocol pkg speaks is refused")
    func unsupportedProtocol() {
        #expect(throws: DiscoveryError.unsupportedProtocol) {
            try ServerDiscovery(
                asked: origin,
                statedOrigin: "https://server.example",
                protocolVersions: [2],
                oauth: oauth()
            )
        }
    }

    @Test("OAuth endpoints on another origin, or another client or callback, are refused")
    func oauthMismatches() {
        #expect(throws: DiscoveryError.foreignEndpoint) {
            try ServerDiscovery(
                asked: origin,
                statedOrigin: "https://server.example",
                protocolVersions: [1],
                oauth: oauth(host: "evil.example")
            )
        }
        #expect(throws: DiscoveryError.clientMismatch) {
            try ServerDiscovery(
                asked: origin,
                statedOrigin: "https://server.example",
                protocolVersions: [1],
                oauth: oauth(clientID: "other")
            )
        }
        #expect(throws: DiscoveryError.clientMismatch) {
            try ServerDiscovery(
                asked: origin,
                statedOrigin: "https://server.example",
                protocolVersions: [1],
                oauth: oauth(redirect: "other://cb")
            )
        }
    }
}
