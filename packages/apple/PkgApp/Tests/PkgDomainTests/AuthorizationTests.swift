import Foundation
import PkgDomain
import Testing

/// A pending request at `https://server.example`, created at `createdAt`.
func pendingAuthorization(createdAt: Date = Date(timeIntervalSince1970: 1_000_000))
    -> PendingAuthorization
{
    PendingAuthorization(
        origin: try! ServerOrigin("https://server.example"),
        oauth: OAuthConfiguration(
            issuer: "https://server.example/api/auth",
            authorizationEndpoint: URL(string: "https://server.example/api/auth/oauth2/authorize")!,
            tokenEndpoint: URL(string: "https://server.example/api/auth/oauth2/token")!,
            revocationEndpoint: URL(string: "https://server.example/api/auth/oauth2/revoke")!,
            audience: "https://server.example/api",
            scopes: ["server", "offline_access"],
            clientID: "pkg-ios",
            redirectURI: URL(string: "pkg-server://oauth/callback")!
        ),
        stateBytes: Array(repeating: 1, count: 32),
        verifierBytes: Array(repeating: 2, count: 32),
        createdAt: createdAt
    )
}

@Suite("Authorization requests")
struct AuthorizationRequestTests {
    @Test("the S256 challenge matches RFC 7636's example")
    func rfcExample() {
        let bytes: [UInt8] = [
            116, 24, 223, 180, 151, 153, 224, 37, 79, 250, 96, 125, 216, 173, 187, 186, 22, 212,
            37, 77, 105, 214, 191, 240, 91, 88, 5, 88, 83, 132, 141, 121,
        ]
        let pending = PendingAuthorization(
            origin: pendingAuthorization().origin,
            oauth: pendingAuthorization().oauth,
            stateBytes: bytes,
            verifierBytes: bytes,
            createdAt: .now
        )
        #expect(pending.codeVerifier == "dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk")
        #expect(pending.codeChallenge == "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM")
    }

    @Test("the authorization URL carries the client, callback, PKCE, state and resource")
    func authorizationURL() throws {
        let pending = pendingAuthorization()
        let items = try #require(
            URLComponents(url: pending.authorizationURL, resolvingAgainstBaseURL: false)?
                .queryItems
        )
        let query = Dictionary(uniqueKeysWithValues: items.map { ($0.name, $0.value ?? "") })
        #expect(query["response_type"] == "code")
        #expect(query["client_id"] == "pkg-ios")
        #expect(query["redirect_uri"] == "pkg-server://oauth/callback")
        #expect(query["code_challenge_method"] == "S256")
        #expect(query["code_challenge"] == pending.codeChallenge)
        #expect(query["state"] == pending.state)
        #expect(query["resource"] == "https://server.example/api")
        #expect(query["scope"] == "server offline_access")
        #expect(query["code_verifier"] == nil)
    }
}

@Suite("Authorization callbacks")
struct AuthorizationCallbackTests {
    let pending = pendingAuthorization()
    let now = Date(timeIntervalSince1970: 1_000_060)

    func callback(_ query: String) -> URL {
        URL(string: "pkg-server://oauth/callback?\(query)")!
    }

    var valid: String {
        "code=abc&state=\(pending.state)&iss=https%3A%2F%2Fserver.example%2Fapi%2Fauth"
    }

    @Test("a callback answering the pending request yields its code")
    func accepted() throws {
        #expect(
            try AuthorizationCallback.code(from: callback(valid), answering: pending, at: now)
                == "abc"
        )
    }

    @Test("a callback without a pending request is refused")
    func noPending() {
        #expect(throws: CallbackRejection.noPendingRequest) {
            try AuthorizationCallback.code(from: callback(valid), answering: nil, at: now)
        }
    }

    @Test("a different state, a missing or foreign issuer, or an expired request is refused")
    func mismatches() {
        let iss = "iss=https%3A%2F%2Fserver.example%2Fapi%2Fauth"
        #expect(throws: CallbackRejection.stateMismatch) {
            try AuthorizationCallback.code(
                from: callback("code=abc&state=other&\(iss)"),
                answering: pending,
                at: now
            )
        }
        #expect(throws: CallbackRejection.issuerMismatch) {
            try AuthorizationCallback.code(
                from: callback("code=abc&state=\(pending.state)"),
                answering: pending,
                at: now
            )
        }
        #expect(throws: CallbackRejection.issuerMismatch) {
            try AuthorizationCallback.code(
                from: callback("code=abc&state=\(pending.state)&iss=https%3A%2F%2Fevil.example"),
                answering: pending,
                at: now
            )
        }
        #expect(throws: CallbackRejection.expired) {
            try AuthorizationCallback.code(
                from: callback(valid),
                answering: pending,
                at: pending.createdAt.addingTimeInterval(PendingAuthorization.lifetime)
            )
        }
    }

    @Test("a callback carrying a token in its query or fragment is refused")
    func tokens() {
        #expect(throws: CallbackRejection.carriesToken) {
            try AuthorizationCallback.code(
                from: callback("\(valid)&access_token=x"),
                answering: pending,
                at: now
            )
        }
        #expect(throws: CallbackRejection.carriesToken) {
            try AuthorizationCallback.code(
                from: URL(string: "pkg-server://oauth/callback?\(valid)#refresh_token=y")!,
                answering: pending,
                at: now
            )
        }
    }

    @Test("an OAuth error answering the request is reported")
    func oauthError() {
        let iss = "iss=https%3A%2F%2Fserver.example%2Fapi%2Fauth"
        #expect(throws: CallbackRejection.authorizationFailed("access_denied", description: nil)) {
            try AuthorizationCallback.code(
                from: callback("error=access_denied&state=\(pending.state)&\(iss)"),
                answering: pending,
                at: now
            )
        }
    }

    @Test("other URLs are not callbacks")
    func notCallbacks() {
        #expect(!AuthorizationCallback.isCallback(URL(string: "pkg-server://connect?protocol=1")!))
        #expect(
            !AuthorizationCallback.isCallback(URL(string: "https://server.example/oauth/callback")!)
        )
        #expect(AuthorizationCallback.isCallback(callback(valid)))
    }
}
