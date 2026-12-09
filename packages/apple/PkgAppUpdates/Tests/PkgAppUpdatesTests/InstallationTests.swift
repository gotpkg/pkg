import Foundation
import Testing

@testable import PkgAppUpdates

@MainActor
@Suite("Manual installation", .timeLimit(.minutes(1)))
struct InstallationTests {
    func harnessWithOffer(
        release: String = Fixtures.release(),
        operatingSystemVersion: OperatingSystemVersion = .init(
            majorVersion: 17,
            minorVersion: 0,
            patchVersion: 0
        )
    ) async throws -> Harness {
        let harness = Harness(operatingSystemVersion: operatingSystemVersion)
        harness.loader.script { request in
            request.url?.path.hasSuffix("/check") == true
                ? Fixtures.available(release) : Fixtures.grant()
        }
        try await harness.activate()
        return harness
    }

    @Test("Requests a grant for exactly the offered artifact and hands its URL to iOS")
    func handsOffGrant() async throws {
        let harness = try await harnessWithOffer()
        #expect(harness.controller.isEnabled(.installUpdate))
        #expect(await harness.controller.requestInstallation() == .handedOff)

        let grant = try #require(harness.loader.calls(to: "grants").first)
        #expect(
            grant.jsonBody == [
                "teamId": "ABCDE12345", "bundleId": Fixtures.bundleIdentifier,
                "artifactId": "art_2",
            ]
        )
        #expect(
            grant.request.value(forHTTPHeaderField: "Authorization") == "Bearer \(Fixtures.secret)"
        )
        let url = try #require(harness.handler.openedURLs.first)
        #expect(url.scheme == "itms-services")
        #expect(harness.controller.lastInstallationOutcome == .handedOff)
        #expect(harness.controller.availableRelease?.artifactID == "art_2")
        #expect(!harness.controller.isRequestingInstallation)
    }

    @Test("A handoff iOS declines is reported, and the request can be retried")
    func declinedHandoff() async throws {
        let harness = try await harnessWithOffer()
        harness.handler.acceptsURLs = false
        #expect(await harness.controller.requestInstallation() == .declinedBySystem)
        harness.handler.acceptsURLs = true
        #expect(await harness.controller.requestInstallation() == .handedOff)
        #expect(harness.loader.calls(to: "grants").count == 2)
    }

    @Test("Rechecks the profile expiry before requesting a grant")
    func rechecksExpiry() async throws {
        let expiry = Date(timeIntervalSince1970: 1_800_000_000 + 600)
        let harness = try await harnessWithOffer(
            release: Fixtures.release(profileExpiresAt: expiry)
        )
        let release = try #require(harness.controller.availableRelease)
        harness.clock.advance(by: .seconds(600))
        #expect(await harness.controller.requestInstallation() == .unavailable)
        #expect(harness.controller.status == .updateUnavailable(release, .expired))
        #expect(harness.loader.calls(to: "grants").isEmpty)
        #expect(harness.handler.openedURLs.isEmpty)
    }

    @Test("Rechecks the minimum iOS version before requesting a grant")
    func rechecksOperatingSystem() async throws {
        let harness = try await harnessWithOffer(
            release: Fixtures.release(minimumOS: "17.4"),
            operatingSystemVersion: .init(majorVersion: 17, minorVersion: 2, patchVersion: 0)
        )
        let release = try #require(harness.controller.availableRelease)
        #expect(await harness.controller.requestInstallation() == .unavailable)
        #expect(
            harness.controller.status == .updateUnavailable(release, .requiresNewerOperatingSystem)
        )
        #expect(harness.loader.calls(to: "grants").isEmpty)
    }

    @Test("Refreshes the offer when the server refuses the grant as stale")
    func refreshesStaleOffer() async throws {
        let harness = Harness()
        let loader = harness.loader
        loader.script { request in
            guard request.url?.path.hasSuffix("/check") == true else {
                return .problem("update.offer-stale", statusCode: 409)
            }
            let checks = loader.calls(to: "check").count
            return Fixtures.available(
                Fixtures.release(artifactID: "art_\(checks + 1)", build: "\(19 + checks)")
            )
        }
        try await harness.activate()
        #expect(harness.controller.availableRelease?.artifactID == "art_2")
        #expect(await harness.controller.requestInstallation() == .offerChanged)
        #expect(harness.controller.availableRelease?.artifactID == "art_3")
        #expect(harness.loader.calls(to: "check").count == 2)
        #expect(harness.handler.openedURLs.isEmpty)
    }

    @Test("Hands nothing to iOS when the credential changed to another server since the offer")
    func credentialMovedServers() async throws {
        let harness = try await harnessWithOffer()
        harness.credentials.lookup = Fixtures.sharedItem(origin: "https://other.example.com")
        #expect(await harness.controller.requestInstallation() == .offerChanged)
        #expect(harness.loader.calls(to: "grants").isEmpty)
        #expect(harness.handler.openedURLs.isEmpty)
    }

    @Test("Settles the credential status when the server refuses the credential")
    func credentialRefusedOnGrant() async throws {
        let harness = Harness()
        harness.loader.script { request in
            request.url?.path.hasSuffix("/check") == true
                ? Fixtures.available()
                : .problem("update.credential-revoked", statusCode: 401)
        }
        try await harness.activate()
        #expect(await harness.controller.requestInstallation() == .unavailable)
        #expect(harness.controller.status == .pkgMustConnect(.credentialRevoked))
    }

    @Test("Refuses a grant URL that is not an itms-services manifest on the server's origin")
    func rejectsForeignGrant() async throws {
        let harness = Harness()
        harness.loader.script { request in
            request.url?.path.hasSuffix("/check") == true
                ? Fixtures.available()
                : Fixtures.grant(manifestOrigin: "https://evil.example.net")
        }
        try await harness.activate()
        #expect(await harness.controller.requestInstallation() == .failed(.invalidResponse))
        #expect(harness.handler.openedURLs.isEmpty)
    }

    @Test("Cancelling the caller before the grant arrives hands nothing to iOS")
    func callerCancellation() async throws {
        let harness = Harness()
        harness.loader.script { request in
            request.url?.path.hasSuffix("/check") == true ? Fixtures.available() : nil
        }
        try await harness.activate()
        let request = Task { await harness.controller.requestInstallation() }
        let grant = try await harness.loader.call(1)
        request.cancel()
        try await grant.cancelled.wait(untilAtLeast: 1)
        #expect(await request.value == .cancelled)
        #expect(harness.handler.openedURLs.isEmpty)
        #expect(harness.controller.isEnabled(.installUpdate))
    }

    @Test("Resigning active before the grant arrives hands nothing to iOS")
    func deactivationCancels() async throws {
        let harness = Harness()
        harness.loader.ignoreCancellation()
        harness.loader.script { request in
            request.url?.path.hasSuffix("/check") == true ? Fixtures.available() : nil
        }
        try await harness.activate()
        let request = Task { await harness.controller.requestInstallation() }
        let grant = try await harness.loader.call(1)
        harness.activity.set(active: false)
        grant.reply(Fixtures.grant())
        #expect(await request.value == .cancelled)
        #expect(harness.handler.openedURLs.isEmpty)
    }

    @Test("Resigning active once the URL reached iOS does not change the outcome")
    func deactivationDuringHandoff() async throws {
        let harness = try await harnessWithOffer()
        harness.handler.onOpen = { _ in harness.activity.set(active: false) }
        #expect(await harness.controller.requestInstallation() == .handedOff)
        #expect(harness.handler.openedURLs.count == 1)
    }

    @Test("Refuses requests without an offer, while inactive, and while another is in progress")
    func refusesRequests() async throws {
        let harness = Harness()
        #expect(await harness.controller.requestInstallation() == .cancelled)
        harness.loader.script { request in
            request.url?.path.hasSuffix("/check") == true ? Fixtures.upToDate : nil
        }
        try await harness.activate()
        #expect(await harness.controller.requestInstallation() == .unavailable)

        harness.loader.script { request in
            request.url?.path.hasSuffix("/check") == true ? Fixtures.available() : nil
        }
        await harness.controller.checkForUpdates()
        let first = Task { await harness.controller.requestInstallation() }
        let grant = try await harness.loader.call(2)
        #expect(harness.controller.isRequestingInstallation)
        #expect(!harness.controller.isEnabled(.installUpdate))
        #expect(await harness.controller.requestInstallation() == .inProgress)
        grant.reply(Fixtures.grant())
        #expect(await first.value == .handedOff)
    }
}
