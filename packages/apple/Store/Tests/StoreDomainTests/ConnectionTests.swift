import Foundation
import StoreDomain
import Testing

@Suite("Store origins")
struct StoreOriginTests {
    @Test(
        "exact origins are normalized",
        arguments: [
            ("https://Store.Example", "https://store.example"),
            ("https://store.example/", "https://store.example"),
            ("https://store.example:443", "https://store.example"),
            ("https://store.example:8443", "https://store.example:8443"),
        ]
    )
    func normalized(text: String, expected: String) throws {
        #expect(try StoreOrigin(text).description == expected)
    }

    @Test(
        "anything but an https origin is refused",
        arguments: [
            ("http://store.example", StoreOriginError.notHTTPS),
            ("ftp://store.example", .notHTTPS),
            ("https://user:secret@store.example", .credentialsNotAllowed),
            ("https://store.example/api", .notAnOrigin),
            ("https://store.example?token=1", .notAnOrigin),
            ("https://store.example#x", .notAnOrigin),
            ("store.example", .malformed),
        ]
    )
    func refused(text: String, error: StoreOriginError) {
        #expect(throws: error) { try StoreOrigin(text) }
    }

    @Test("typed URLs are reduced to their origin and default to https")
    func typed() throws {
        #expect(try StoreOrigin.typed(" store.example ").description == "https://store.example")
        #expect(
            try StoreOrigin.typed("https://Store.example/catalog?x=1").description
                == "https://store.example"
        )
        #expect(throws: StoreOriginError.notHTTPS) { try StoreOrigin.typed("http://store.example") }
        #expect(throws: StoreOriginError.credentialsNotAllowed) {
            try StoreOrigin.typed("https://a:b@store.example")
        }
    }

    @Test("an origin contains only https URLs on the same host and port")
    func contains() throws {
        let origin = try StoreOrigin("https://store.example")
        #expect(origin.contains(URL(string: "https://store.example/api/auth/oauth2/token")!))
        #expect(!origin.contains(URL(string: "https://evil.example/api/auth/oauth2/token")!))
        #expect(!origin.contains(URL(string: "http://store.example/token")!))
        #expect(!origin.contains(URL(string: "https://store.example:8443/token")!))
    }
}

@Suite("Connection links")
struct ConnectionLinkTests {
    @Test("a link names an origin and a protocol version")
    func valid() throws {
        let link = try ConnectionLink(
            URL(string: "pkg-store://connect?origin=https%3A%2F%2Fstore.example&protocol=1")!
        )
        #expect(link.origin == (try StoreOrigin("https://store.example")))
        #expect(link.protocolVersion == 1)
    }

    @Test("a link without an origin only opens pkg")
    func openOnly() throws {
        let link = try ConnectionLink(URL(string: "pkg-store://connect?protocol=1")!)
        #expect(link.origin == nil)
    }

    @Test(
        "malformed and credential-bearing links are refused",
        arguments: [
            (
                "pkg-store://connect?origin=https%3A%2F%2Fstore.example&protocol=1&token=abc",
                ConnectionLinkError.unexpectedParameter("token")
            ),
            ("pkg-store://connect?origin=https%3A%2F%2Fstore.example", .missingParameter),
            (
                "pkg-store://connect?origin=https%3A%2F%2Fa.example&origin=https%3A%2F%2Fb.example&protocol=1",
                .missingParameter
            ),
            (
                "pkg-store://connect?origin=http%3A%2F%2Fstore.example&protocol=1",
                .invalidOrigin(.notHTTPS)
            ),
            (
                "pkg-store://connect?origin=https%3A%2F%2Fstore.example&protocol=2",
                .unsupportedProtocol(2)
            ),
            ("pkg-store://oauth/callback?code=1", .notAConnectionLink),
            ("https://store.example/connect?protocol=1", .notAConnectionLink),
        ]
    )
    func refused(text: String, error: ConnectionLinkError) {
        #expect(throws: error) { try ConnectionLink(URL(string: text)!) }
    }
}

@Suite("Store discovery")
struct StoreDiscoveryTests {
    let origin = try! StoreOrigin("https://store.example")

    func oauth(
        host: String = "store.example",
        clientID: String = "pkg-ios",
        redirect: String = "pkg-store://oauth/callback"
    ) -> OAuthConfiguration {
        OAuthConfiguration(
            issuer: "https://\(host)/api/auth",
            authorizationEndpoint: URL(string: "https://\(host)/api/auth/oauth2/authorize")!,
            tokenEndpoint: URL(string: "https://\(host)/api/auth/oauth2/token")!,
            revocationEndpoint: URL(string: "https://\(host)/api/auth/oauth2/revoke")!,
            audience: "https://\(host)/api",
            scopes: ["store", "offline_access"],
            clientID: clientID,
            redirectURI: URL(string: redirect)!
        )
    }

    @Test("a store describing itself at the asked origin is accepted")
    func accepted() throws {
        let discovery = try StoreDiscovery(
            asked: origin,
            name: "Family Apps",
            statedOrigin: "https://store.example",
            protocolVersions: [1],
            oauth: oauth()
        )
        #expect(discovery.name == "Family Apps")
    }

    @Test("a store that names another origin is refused")
    func differentOrigin() {
        #expect(throws: DiscoveryError.differentOrigin) {
            try StoreDiscovery(
                asked: origin,
                name: "x",
                statedOrigin: "https://other.example",
                protocolVersions: [1],
                oauth: oauth()
            )
        }
    }

    @Test("a store without a protocol pkg speaks is refused")
    func unsupportedProtocol() {
        #expect(throws: DiscoveryError.unsupportedProtocol) {
            try StoreDiscovery(
                asked: origin,
                name: "x",
                statedOrigin: "https://store.example",
                protocolVersions: [2],
                oauth: oauth()
            )
        }
    }

    @Test("OAuth endpoints on another origin, or another client or callback, are refused")
    func oauthMismatches() {
        #expect(throws: DiscoveryError.foreignEndpoint) {
            try StoreDiscovery(
                asked: origin,
                name: "x",
                statedOrigin: "https://store.example",
                protocolVersions: [1],
                oauth: oauth(host: "evil.example")
            )
        }
        #expect(throws: DiscoveryError.clientMismatch) {
            try StoreDiscovery(
                asked: origin,
                name: "x",
                statedOrigin: "https://store.example",
                protocolVersions: [1],
                oauth: oauth(clientID: "other")
            )
        }
        #expect(throws: DiscoveryError.clientMismatch) {
            try StoreDiscovery(
                asked: origin,
                name: "x",
                statedOrigin: "https://store.example",
                protocolVersions: [1],
                oauth: oauth(redirect: "other://cb")
            )
        }
    }
}
