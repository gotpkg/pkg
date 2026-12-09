import CoreGraphics
import Foundation
import HTTPTypes
import ImageIO
import OpenAPIRuntime
import PkgDomain
import PkgFeature
import Synchronization
import Testing

@testable import PkgServices

func fixture(_ name: String) throws -> Data {
    let url = try #require(Bundle.module.url(forResource: "Fixtures/\(name)", withExtension: nil))
    return try Data(contentsOf: url)
}

/// Answers every request with one status and body, and records the requests.
final class StubTransport: ClientTransport {
    let status: HTTPResponse.Status
    let body: Data
    let requests = Mutex<[HTTPRequest]>([])
    let bodies = Mutex<[Data]>([])

    init(status: HTTPResponse.Status = .ok, body: Data) {
        self.status = status
        self.body = body
    }

    func send(
        _ request: HTTPRequest,
        body: HTTPBody?,
        baseURL: URL,
        operationID: String
    ) async throws -> (HTTPResponse, HTTPBody?) {
        requests.withLock { $0.append(request) }
        if let body {
            let data = try await Data(collecting: body, upTo: 1 << 20)
            bodies.withLock { $0.append(data) }
        }
        var response = HTTPResponse(status: status)
        response.headerFields[.contentType] =
            status.code < 400 ? "application/json" : "application/problem+json"
        return (response, HTTPBody(self.body))
    }
}

struct NoTokenEndpoint: OAuthTokenEndpoint {
    func exchange(code: String, for pending: PendingAuthorization) async throws -> TokenSet {
        throw OAuthTokenError.invalidGrant
    }

    func refresh(_ tokens: TokenSet, with oauth: OAuthConfiguration) async throws -> TokenSet {
        throw OAuthTokenError.invalidGrant
    }

    func revoke(refreshToken: String, with oauth: OAuthConfiguration) async throws {}
}

struct NoSecrets: SessionSecrets {
    func tokens(for connection: ServerConnection) throws -> TokenSet? { nil }
    func save(_ tokens: TokenSet, for connection: ServerConnection) throws {}
    func deleteTokens(for connection: ServerConnection) throws {}
    func pendingAuthorization() throws -> PendingAuthorization? { nil }
    func save(_ pending: PendingAuthorization) throws {}
    func deletePendingAuthorization() throws {}
    func notificationContentKey(for origin: ServerOrigin) throws -> NotificationContentKey? { nil }
    func save(_ key: NotificationContentKey, for origin: ServerOrigin) throws {}
    func deleteNotificationContentKey(for origin: ServerOrigin) throws {}
}

func server(_ transport: StubTransport) throws -> OpenAPIServer {
    let origin = try ServerOrigin("https://server.example")
    let connection = ServerConnection(
        discovery: try ServerDiscovery(
            asked: origin,
            statedOrigin: "https://server.example",
            protocolVersions: [1],
            oauth: OAuthConfiguration(
                issuer: "https://server.example/api/auth",
                authorizationEndpoint: URL(string: "https://server.example/a")!,
                tokenEndpoint: URL(string: "https://server.example/t")!,
                revocationEndpoint: URL(string: "https://server.example/r")!,
                audience: "https://server.example/api",
                scopes: [],
                clientID: "pkg-ios",
                redirectURI: URL(string: "pkg-server://oauth/callback")!
            )
        ),
        clientInstallationID: "c"
    )
    let tokens = TokenSource(
        tokens: TokenSet(accessToken: "pkga_1", refreshToken: "pkgr_1"),
        connection: connection,
        endpoint: NoTokenEndpoint(),
        secrets: NoSecrets(),
        sessionEnded: {}
    )
    return OpenAPIServer(origin: origin, tokens: tokens, transport: transport)
}

@Suite("The generated client's answers")
struct OpenAPIServerTests {
    @Test("an app with every optional value decodes, unknown kinds included")
    func fullApp() async throws {
        let transport = StubTransport(body: try fixture("app.json"))
        let app = try await server(transport).app("app_1")

        let current = try #require(app.current)
        #expect(current.state == .available)
        #expect(current.signingMode == .development)
        #expect(current.profileExpiresAt == Date(timeIntervalSince1970: 1_827_316_800))
        #expect(
            current.compatibilityChanges.map(\.kind) == [
                .iCloudEnvironment, .other("something-new"),
            ]
        )
        #expect(app.caller.lastReport?.build == "1")
        #expect(app.caller.updateAvailable)
        #expect(app.hasArtwork)
        #expect(app.audience == .groups(["Beta Testers", "Family"]))
        let request = try #require(transport.requests.withLock { $0.first })
        #expect(request.headerFields[.authorization] == "Bearer pkga_1")
        #expect(request.path == "/apps/app_1")
    }

    @Test("a push subscription sends the content key in base64")
    func pushSubscription() async throws {
        let transport = StubTransport(
            body: Data(
                #"{"clientInstallationId":"client_1","environment":"development","topic":"dev.gotpkg.pkg","createdAt":"2026-12-09T00:00:00.000Z","updatedAt":"2026-12-09T00:00:00.000Z"}"#
                    .utf8
            )
        )
        let key = Data((1...32).map { UInt8($0) })
        try await server(transport).subscribeToPush(
            client: "client_1",
            token: "ab01",
            environment: .development,
            topic: "dev.gotpkg.pkg",
            contentKey: key
        )

        let body = try #require(transport.bodies.withLock { $0.first })
        let sent = try #require(try JSONSerialization.jsonObject(with: body) as? [String: String])
        #expect(sent["contentKey"] == key.base64EncodedString())
        #expect(sent["token"] == "ab01")
    }

    @Test("null values decode as absent, and unknown fields are ignored")
    func nulls() async throws {
        let app = try await server(StubTransport(body: try fixture("app-without-build.json"))).app(
            "x"
        )
        #expect(app.current == nil)
        #expect(app.description == nil)
        #expect(!app.hasArtwork)
        #expect(app.caller.lastRequest == nil)
        #expect(app.audience == nil)
    }

    @Test("problem details become the stable code, and 401 ends the session")
    func problems() async throws {
        let gone = StubTransport(
            status: .gone,
            body: Data(
                #"{"type":"urn:pkg-server:problem:artifact.withdrawn","title":"Withdrawn","status":410,"detail":"The build was withdrawn.","code":"artifact.withdrawn"}"#
                    .utf8
            )
        )
        await #expect(
            throws: ServerAPIError.problem(
                code: "artifact.withdrawn",
                status: 410,
                detail: "The build was withdrawn."
            )
        ) {
            try await server(gone).requestInstallation(of: "a")
        }
        #expect(ProblemMiddleware.error(status: 401, body: Data()) == .sessionEnded)
        #expect(
            ProblemMiddleware.error(status: 502, body: Data("<html>".utf8))
                == .problem(code: "http.502", status: 502, detail: "")
        )
    }

    @Test("a grant that is not an itms-services URL is refused")
    func grantURL() async throws {
        let body = Data(
            #"{"artifactId":"a","itmsServicesUrl":"https://evil.example/x","manifestUrl":"https://server.example/dl/t/manifest.plist","expiresAt":"2026-11-28T09:45:00.000Z"}"#
                .utf8
        )
        await #expect(throws: ServerAPIError.self) {
            try await server(StubTransport(status: .created, body: body)).requestInstallation(
                of: "a"
            )
        }
    }
}

@Suite("OAuth token requests")
struct TokenEndpointTests {
    @Test("forms are percent-encoded per RFC 3986's unreserved set")
    func formEncoding() {
        #expect(
            TokenEndpointService.formEncoded([
                "redirect_uri": "pkg-server://oauth/callback",
                "code": "a+b/c=",
            ]) == "code=a%2Bb%2Fc%3D&redirect_uri=pkg-server%3A%2F%2Foauth%2Fcallback"
        )
    }

    @Test("invalid_grant is told apart from other OAuth errors")
    func errors() {
        #expect(
            TokenEndpointService.error(from: Data(#"{"error":"invalid_grant"}"#.utf8))
                == .invalidGrant
        )
        #expect(
            TokenEndpointService.error(from: Data(#"{"error":"invalid_client"}"#.utf8))
                == .refused("invalid_client")
        )
        #expect(TokenEndpointService.error(from: Data("nope".utf8)) == .malformedResponse)
    }
}

@Suite("Embedded provisioning profile")
struct EmbeddedProfileTests {
    @Test("the push environment comes from the profile's entitlements")
    func pushEnvironment() throws {
        #expect(
            EmbeddedProfile.pushEnvironment(inProfile: try fixture("embedded.mobileprovision"))
                == .development
        )
        #expect(EmbeddedProfile.pushEnvironment(inProfile: Data("no plist here".utf8)) == nil)
        #expect(EmbeddedProfile.pushEnvironment(in: Bundle.module) == nil)
    }
}

@Suite("Profile image encoding")
struct ProfileImageEncoderTests {
    let encoder = ImageIOProfileImageEncoder()

    /// A JPEG `width`×`height` whose left half is red and right half blue, stored with the EXIF
    /// orientation `orientation` and a location.
    func photo(width: Int, height: Int, orientation: CGImagePropertyOrientation) throws -> Data {
        let context = try #require(
            CGContext(
                data: nil,
                width: width,
                height: height,
                bitsPerComponent: 8,
                bytesPerRow: 0,
                space: CGColorSpace(name: CGColorSpace.sRGB)!,
                bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue
            )
        )
        context.setFillColor(red: 1, green: 0, blue: 0, alpha: 1)
        context.fill(CGRect(x: 0, y: 0, width: width / 2, height: height))
        context.setFillColor(red: 0, green: 0, blue: 1, alpha: 1)
        context.fill(CGRect(x: width / 2, y: 0, width: width - width / 2, height: height))
        let image = try #require(context.makeImage())
        let data = NSMutableData()
        let destination = try #require(
            CGImageDestinationCreateWithData(data, "public.jpeg" as CFString, 1, nil)
        )
        CGImageDestinationAddImage(
            destination,
            image,
            [
                kCGImagePropertyOrientation: orientation.rawValue,
                kCGImagePropertyGPSDictionary: [
                    kCGImagePropertyGPSLatitude: 47.6, kCGImagePropertyGPSLatitudeRef: "N",
                ],
            ] as CFDictionary
        )
        #expect(CGImageDestinationFinalize(destination))
        return data as Data
    }

    func color(at point: (Int, Int), in image: CGImage) throws -> (red: UInt8, blue: UInt8) {
        var pixel = [UInt8](repeating: 0, count: 4)
        let context = try #require(
            CGContext(
                data: &pixel,
                width: 1,
                height: 1,
                bitsPerComponent: 8,
                bytesPerRow: 4,
                space: CGColorSpace(name: CGColorSpace.sRGB)!,
                bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue
            )
        )
        context.draw(
            image,
            in: CGRect(
                x: -point.0,
                y: -(image.height - 1 - point.1),
                width: image.width,
                height: image.height
            )
        )
        return (pixel[0], pixel[2])
    }

    @Test("decoding draws the photo's orientation into its pixels")
    func upright() throws {
        // Orientation 6 (.right) shows the stored image turned a quarter clockwise: the stored
        // left half (red) appears on top.
        let image = try encoder.uprightImage(
            from: photo(width: 200, height: 100, orientation: .right)
        )
        #expect(image.width == 100)
        #expect(image.height == 200)
        #expect(try color(at: (50, 20), in: image).red > 200)
        #expect(try color(at: (50, 180), in: image).blue > 200)
    }

    @Test("the upload is a square JPEG within the limits with no metadata")
    func upload() throws {
        let image = try encoder.uprightImage(
            from: photo(width: 3000, height: 2000, orientation: .up)
        )
        let jpeg = try encoder.jpeg(
            of: image,
            cropping: ProfileImageCrop.centered(
                in: CGSize(width: image.width, height: image.height)
            )
        )
        #expect(jpeg.count <= ProfileImageCrop.maximumBytes)
        let source = try #require(CGImageSourceCreateWithData(jpeg as CFData, nil))
        let properties = try #require(
            CGImageSourceCopyPropertiesAtIndex(source, 0, nil) as? [CFString: Any]
        )
        #expect(properties[kCGImagePropertyPixelWidth] as? Int == 1024)
        #expect(properties[kCGImagePropertyPixelHeight] as? Int == 1024)
        #expect(properties[kCGImagePropertyGPSDictionary] == nil)
        #expect((properties[kCGImagePropertyOrientation] as? Int ?? 1) == 1)
        #expect(CGImageSourceGetType(source) as String? == "public.jpeg")
    }

    @Test("a small square keeps its size")
    func small() throws {
        let image = try encoder.uprightImage(from: photo(width: 300, height: 300, orientation: .up))
        let jpeg = try encoder.jpeg(
            of: image,
            cropping: .centered(in: CGSize(width: 300, height: 300))
        )
        let source = try #require(CGImageSourceCreateWithData(jpeg as CFData, nil))
        let properties = CGImageSourceCopyPropertiesAtIndex(source, 0, nil) as? [CFString: Any]
        #expect(properties?[kCGImagePropertyPixelWidth] as? Int == 300)
    }

    @Test("data that is not an image is refused")
    func unreadable() {
        #expect(throws: ImageIOProfileImageEncoder.Failure.unreadable) {
            try encoder.uprightImage(from: Data("text".utf8))
        }
    }
}
