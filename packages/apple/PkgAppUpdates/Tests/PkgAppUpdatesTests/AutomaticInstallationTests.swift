import Foundation
import Testing

@testable import PkgAppUpdates

@MainActor
@Suite("Automatic installation", .timeLimit(.minutes(1)))
struct AutomaticInstallationTests {
    func automaticHarness(
        preparation: InstallationPreparation? = nil,
        suite: DefaultsSuite = DefaultsSuite()
    ) -> Harness {
        let harness = Harness(installationMode: .automatic(preparation: preparation), suite: suite)
        harness.loader.script { request in
            request.url?.path.hasSuffix("/check") == true ? Fixtures.available() : Fixtures.grant()
        }
        return harness
    }

    @Test("Prompts once for a new release while active")
    func promptsOnce() async throws {
        let harness = automaticHarness()
        try await harness.activate()
        #expect(await harness.settleInstallation() == .handedOff)
        #expect(harness.handler.openedURLs.count == 1)
        #expect(
            harness.promptStore.hasPrompted(
                for: UpdatePromptKey(
                    serverOrigin: Fixtures.origin,
                    bundleIdentifier: Fixtures.bundleIdentifier,
                    artifactID: "art_2"
                )
            )
        )

        try await harness.advanceToNextPoll()
        harness.activity.set(active: false)
        try await harness.activate()
        #expect(harness.controller.installationTask == nil)
        #expect(harness.handler.openedURLs.count == 1)
        #expect(harness.loader.calls(to: "grants").count == 1)
    }

    @Test("Dismissing the prompt does not bring it back, and manual retry stays available")
    func manualRetryAfterDismissal() async throws {
        let harness = automaticHarness()
        try await harness.activate()
        _ = await harness.settleInstallation()
        harness.activity.set(active: false)
        try await harness.activate()
        #expect(harness.handler.openedURLs.count == 1)
        #expect(harness.controller.isEnabled(.installUpdate))
        #expect(await harness.controller.requestInstallation() == .handedOff)
        #expect(harness.handler.openedURLs.count == 2)
    }

    @Test("Remembers prompts across launches in the app's defaults")
    func persistsPrompts() async throws {
        let suite = DefaultsSuite()
        let harness = automaticHarness(suite: suite)
        try await harness.activate()
        _ = await harness.settleInstallation()
        harness.relaunch()
        try await harness.activate()
        #expect(harness.controller.availableRelease?.artifactID == "art_2")
        #expect(harness.controller.installationTask == nil)
        #expect(harness.handler.openedURLs.count == 1)
    }

    @Test("Prompts again for a different artifact or server origin")
    func promptKeyScope() async throws {
        let harness = automaticHarness()
        try await harness.activate()
        _ = await harness.settleInstallation()
        harness.loader.script { request in
            request.url?.path.hasSuffix("/check") == true
                ? Fixtures.available(Fixtures.release(artifactID: "art_3", build: "30"))
                : Fixtures.grant()
        }
        try await harness.advanceToNextPoll()
        #expect(await harness.settleInstallation() == .handedOff)

        harness.credentials.lookup = Fixtures.sharedItem(origin: "https://other.example.com")
        harness.loader.script { request in
            request.url?.path.hasSuffix("/check") == true
                ? Fixtures.available(Fixtures.release(artifactID: "art_3", build: "30"))
                : Fixtures.grant(manifestOrigin: "https://other.example.com")
        }
        try await harness.advanceToNextPoll()
        #expect(await harness.settleInstallation() == .handedOff)
        #expect(harness.handler.openedURLs.count == 3)
    }

    @Test("Never prompts while inactive")
    func neverWhileInactive() async throws {
        let harness = automaticHarness()
        harness.loader.ignoreCancellation()
        harness.loader.script { request in
            request.url?.path.hasSuffix("/check") == true ? nil : Fixtures.grant()
        }
        harness.activity.set(active: true)
        let check = try await harness.loader.call(0)
        let task = try #require(harness.controller.checkOperation?.task)
        harness.activity.set(active: false)
        check.reply(Fixtures.available())
        await task.value
        #expect(harness.controller.installationTask == nil)
        #expect(harness.handler.openedURLs.isEmpty)
        #expect(harness.loader.calls(to: "grants").isEmpty)
    }

    @Test("Runs the preparation before the grant and the handoff")
    func preparesFirst() async throws {
        let order = OrderLog()
        let harness = automaticHarness(preparation: { order.append("prepared") })
        harness.handler.onOpen = { _ in order.append("opened") }
        try await harness.activate()
        #expect(await harness.settleInstallation() == .handedOff)
        #expect(order.entries == ["prepared", "opened"])
    }

    @Test("A failing preparation hands nothing to iOS and does not prompt again")
    func failingPreparation() async throws {
        struct SaveFailed: Error {}
        let harness = automaticHarness(preparation: { throw SaveFailed() })
        try await harness.activate()
        #expect(await harness.settleInstallation() == .preparationFailed)
        #expect(harness.loader.calls(to: "grants").isEmpty)
        #expect(harness.handler.openedURLs.isEmpty)
        try await harness.advanceToNextPoll()
        #expect(harness.controller.installationTask == nil)
        #expect(harness.controller.lastInstallationOutcome == .preparationFailed)
    }

    @Test("A cancelled preparation hands nothing to iOS")
    func cancelledPreparation() async throws {
        let harness = automaticHarness(preparation: { throw CancellationError() })
        try await harness.activate()
        #expect(await harness.settleInstallation() == .cancelled)
        #expect(harness.handler.openedURLs.isEmpty)
    }

    @Test("Resigning active during the preparation hands nothing to iOS")
    func deactivationDuringPreparation() async throws {
        let gate = PreparationGate()
        let harness = automaticHarness(preparation: { try await gate.wait() })
        try await harness.activate()
        try await harness.waitUntil { gate.isWaiting }
        harness.activity.set(active: false)
        #expect(await harness.settleInstallation() == .cancelled)
        #expect(harness.loader.calls(to: "grants").isEmpty)
        #expect(harness.handler.openedURLs.isEmpty)
    }

    @Test("Never prompts for a release that is already ineligible")
    func skipsIneligible() async throws {
        let harness = Harness(installationMode: .automatic())
        harness.loader.script { _ in
            Fixtures.available(
                Fixtures.release(profileExpiresAt: Date(timeIntervalSince1970: 1_800_000_000))
            )
        }
        try await harness.activate()
        guard case .updateUnavailable(_, .expired) = harness.controller.status else {
            Issue.record("Expected an expired release, got \(harness.controller.status)")
            return
        }
        #expect(harness.controller.installationTask == nil)
        #expect(harness.handler.openedURLs.isEmpty)
    }
}

@MainActor
final class OrderLog {
    private(set) var entries: [String] = []

    func append(_ entry: String) {
        entries.append(entry)
    }
}

/// A preparation that waits until cancelled.
@MainActor
final class PreparationGate {
    private(set) var isWaiting = false

    func wait() async throws {
        isWaiting = true
        while true {
            try await Task.sleep(for: .seconds(60))
        }
    }
}
