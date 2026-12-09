import Foundation
import Testing

@testable import PkgAppUpdates

@MainActor
@Suite("Shared credential states", .timeLimit(.minutes(1)))
struct CredentialStateTests {
    @Test(
        "Settles a distinct status without contacting the server when the shared item is unusable",
        arguments: [
            (SharedItemLookup.missingEntitlement, UpdateStatus.keychainEntitlementMissing),
            (.notFound, .pkgMustConnect(.credentialMissing)),
            (.unreadable, .credentialUnreadable),
            (.found(Data("not json".utf8)), .credentialUnreadable),
            (
                .found(Data(#"{"origin":"https://apps.example.com","protocolVersion":1}"#.utf8)),
                .credentialUnreadable
            ),
            (Fixtures.sharedItem(origin: "http://apps.example.com"), .credentialUnreadable),
            (Fixtures.sharedItem(protocolVersion: "0"), .credentialUnreadable),
            (Fixtures.sharedItem(credential: "has space"), .credentialUnreadable),
            (
                Fixtures.sharedItem(expiresAt: Date(timeIntervalSince1970: 1_800_000_000)),
                .pkgMustConnect(.credentialExpired)
            ),
        ]
    )
    func localCredentialStates(lookup: SharedItemLookup, expected: UpdateStatus) async throws {
        let harness = Harness()
        harness.credentials.lookup = lookup
        try await harness.activate()
        #expect(harness.controller.status == expected)
        #expect(harness.loader.allCalls.isEmpty)
    }

    @Test(
        "Maps the server's credential problems to distinct statuses",
        arguments: [
            ("update.credential-missing", 401, UpdateStatus.pkgMustConnect(.credentialMissing)),
            ("update.credential-expired", 401, .pkgMustConnect(.credentialExpired)),
            ("update.credential-revoked", 401, .pkgMustConnect(.credentialRevoked)),
            ("update.team-mismatch", 403, .teamMismatch),
            (
                "update.something-new", 403,
                .failed(.unexpectedResponse(statusCode: 403, problemCode: "update.something-new"))
            ),
        ]
    )
    func serverCredentialStates(code: String, statusCode: Int, expected: UpdateStatus) async throws
    {
        let harness = Harness()
        harness.loader.script { _ in .problem(code, statusCode: statusCode) }
        try await harness.activate()
        #expect(harness.controller.status == expected)
    }

    @Test("Uses the shared credential only for the pinned origin")
    func originPinning() async throws {
        let harness = Harness(pinnedOrigin: Fixtures.otherOrigin)
        harness.loader.script { _ in Fixtures.upToDate }
        try await harness.activate()
        #expect(
            harness.controller.status
                == .originMismatch(expected: Fixtures.otherOrigin, actual: Fixtures.origin)
        )
        #expect(harness.loader.allCalls.isEmpty)

        harness.credentials.lookup = Fixtures.sharedItem(origin: "https://other.example.com")
        await harness.controller.checkForUpdates()
        #expect(harness.controller.status == .upToDate)
        #expect(harness.loader.allCalls.map { $0.request.url?.host() } == ["other.example.com"])
    }

    @Test("Sends the credential as a bearer token with the app's identity, to the item's origin")
    func checkRequest() async throws {
        let harness = Harness(
            operatingSystemVersion: .init(majorVersion: 27, minorVersion: 2, patchVersion: 1)
        )
        harness.loader.script { _ in Fixtures.upToDate }
        try await harness.activate()
        let call = try #require(harness.loader.allCalls.first)
        #expect(call.request.url == URL(string: "https://apps.example.com/api/updates/v1/check"))
        #expect(call.request.httpMethod == "POST")
        #expect(
            call.request.value(forHTTPHeaderField: "Authorization") == "Bearer \(Fixtures.secret)"
        )
        #expect(
            call.jsonBody == [
                "teamId": "ABCDE12345",
                "bundleId": Fixtures.bundleIdentifier,
                "version": "1.0",
                "build": "10",
                "osVersion": "27.2.1",
            ]
        )
    }

    @Test("Opens pkg's connection link for the known server when pkg must connect")
    func opensPkg() async throws {
        let harness = Harness()
        harness.loader.script { _ in .problem("update.credential-revoked", statusCode: 401) }
        try await harness.activate()
        #expect(harness.controller.isEnabled(.openPkg))
        #expect(await harness.controller.openPkg())
        #expect(
            harness.handler.openedURLs == [
                URL(
                    string: "pkg-server://connect?origin=https%3A%2F%2Fapps.example.com&protocol=1"
                )!
            ]
        )
    }

    @Test("Opens pkg without an origin when neither the item nor a pin names one")
    func opensPkgWithoutOrigin() async throws {
        let harness = Harness()
        harness.credentials.lookup = .notFound
        try await harness.activate()
        #expect(await harness.controller.openPkg())
        #expect(harness.handler.openedURLs == [URL(string: "pkg-server://connect?protocol=1")!])
    }

    @Test("Does not open pkg when it does not need to connect")
    func doesNotOpenPkg() async throws {
        let harness = Harness()
        harness.loader.script { _ in Fixtures.upToDate }
        try await harness.activate()
        #expect(!harness.controller.isAvailable(.openPkg))
        #expect(await harness.controller.openPkg() == false)
        #expect(harness.handler.openedURLs.isEmpty)
    }
}
