import Foundation
import Testing
import UIKit

@testable import PkgAppUpdates

@MainActor
@Suite("Integration helpers", .timeLimit(.minutes(1)))
struct IntegrationHelperTests {
    @Test("Each action is available for its status and enabled only while it can run")
    func availabilityAndEnabledState() async throws {
        let harness = Harness()
        #expect(harness.controller.isAvailable(.checkForUpdates))
        #expect(!harness.controller.isAvailable(.installUpdate))
        #expect(!harness.controller.isEnabled(.checkForUpdates))

        harness.loader.script { request in
            request.url?.path.hasSuffix("/check") == true ? Fixtures.available() : nil
        }
        try await harness.activate()
        #expect(harness.controller.isAvailable(.installUpdate))
        #expect(harness.controller.isEnabled(.installUpdate))
        #expect(!harness.controller.isAvailable(.openPkg))
        #expect(harness.controller.isEnabled(.checkForUpdates))

        harness.activity.set(active: false)
        #expect(harness.controller.isAvailable(.installUpdate))
        #expect(!harness.controller.isEnabled(.installUpdate))
    }

    @Test("Performs actions through the controller")
    func performsActions() async throws {
        let harness = Harness()
        harness.loader.script { request in
            request.url?.path.hasSuffix("/check") == true ? Fixtures.available() : Fixtures.grant()
        }
        try await harness.activate()
        await harness.controller.perform(.installUpdate)
        #expect(harness.controller.lastInstallationOutcome == .handedOff)
        await harness.controller.perform(.checkForUpdates)
        #expect(harness.loader.calls(to: "check").count == 2)
    }

    @Test("Calls an observation handler now and after each change until cancelled")
    func observesChanges() async throws {
        let harness = Harness()
        var seen: [UpdateStatus] = []
        let observation = harness.controller.observe { seen.append($0.status) }
        #expect(seen == [.notChecked])

        harness.loader.script { _ in Fixtures.upToDate }
        try await harness.activate()
        try await harness.waitUntil { seen.last == .upToDate }

        observation.cancel()
        harness.loader.script { _ in Fixtures.check(outcome: "unknown-app") }
        await harness.controller.checkForUpdates()
        #expect(harness.controller.status == .unknownApp)
        #expect(!seen.contains(.unknownApp))
    }

    @Test("Creates a UIAction with the app's title")
    func makesAction() {
        let harness = Harness()
        let action = harness.controller.makeAction(for: .installUpdate, title: "Install Boxie 1.1")
        #expect(action.title == "Install Boxie 1.1")
    }
}
