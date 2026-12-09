import Foundation
import Testing

@testable import PkgAppUpdates

@MainActor
@Suite("Launch reports", .timeLimit(.minutes(1)))
struct LaunchReportTests {
    func reportingHarness(
        suite: DefaultsSuite = DefaultsSuite(),
        runningBuild: RunningBuild = Fixtures.runningBuild(),
        reportsLaunches: Bool = true
    ) -> Harness {
        let harness = Harness(
            reportsLaunches: reportsLaunches,
            runningBuild: runningBuild,
            suite: suite
        )
        harness.loader.script { request in
            request.url?.path.hasSuffix("/check") == true ? Fixtures.upToDate : .noContent()
        }
        return harness
    }

    func reports(_ harness: Harness) -> [[String: String]] {
        harness.loader.calls(to: "launch-reports").map(\.jsonBody)
    }

    @Test("Reports the running build the first time the process becomes active")
    func reportsFirstActivation() async throws {
        let harness = reportingHarness()
        try await harness.activate()
        await harness.settleLaunchReport()
        let report = try #require(reports(harness).first)
        #expect(report["teamId"] == "ABCDE12345")
        #expect(report["bundleId"] == Fixtures.bundleIdentifier)
        #expect(report["version"] == "1.0")
        #expect(report["build"] == "10")
        #expect(report["osVersion"] == "17.0.0")
        #expect(UUID(uuidString: report["installationId"] ?? "") != nil)
        #expect(
            harness.loader.calls(to: "launch-reports").first?.request.value(
                forHTTPHeaderField: "Authorization"
            )
                == "Bearer \(Fixtures.secret)"
        )
    }

    @Test("Sends no further report in the same process until 24 hours have passed")
    func atMostDaily() async throws {
        let harness = reportingHarness()
        try await harness.activate()
        await harness.settleLaunchReport()
        harness.activity.set(active: false)
        try await harness.activate()
        await harness.settleLaunchReport()
        #expect(reports(harness).count == 1)

        harness.activity.set(active: false)
        harness.clock.advance(by: .seconds(24 * 60 * 60))
        try await harness.activate()
        await harness.settleLaunchReport()
        #expect(reports(harness).count == 2)
    }

    @Test("Reports again when a new process becomes active, with the same installation ID")
    func reportsEachProcess() async throws {
        let suite = DefaultsSuite()
        let harness = reportingHarness(suite: suite)
        try await harness.activate()
        await harness.settleLaunchReport()
        harness.relaunch()
        try await harness.activate()
        await harness.settleLaunchReport()
        let ids = reports(harness).map { $0["installationId"] }
        #expect(ids.count == 2)
        #expect(ids[0] == ids[1])
    }

    @Test("Reports a build that differs from the last delivered report")
    func reportsNewBuild() {
        let lastDelivery = LaunchReportLedger.Delivery(
            build: "10",
            deliveredAt: Date(timeIntervalSince1970: 0),
            version: "1.0"
        )
        let now = Date(timeIntervalSince1970: 3600)
        #expect(
            !LaunchReportPolicy.isReportDue(
                isFirstActivationInProcess: false,
                runningBuild: Fixtures.runningBuild(version: "1.0", build: "10"),
                lastDelivery: lastDelivery,
                now: now
            )
        )
        #expect(
            LaunchReportPolicy.isReportDue(
                isFirstActivationInProcess: false,
                runningBuild: Fixtures.runningBuild(version: "1.0", build: "11"),
                lastDelivery: lastDelivery,
                now: now
            )
        )
        #expect(
            LaunchReportPolicy.isReportDue(
                isFirstActivationInProcess: false,
                runningBuild: Fixtures.runningBuild(version: "1.0", build: "10"),
                lastDelivery: nil,
                now: now
            )
        )
    }

    @Test("Regenerates the installation ID after reinstallation empties the app's container")
    func installationIDPerInstallation() async throws {
        let first = reportingHarness()
        try await first.activate()
        await first.settleLaunchReport()
        let reinstalled = reportingHarness()
        try await reinstalled.activate()
        await reinstalled.settleLaunchReport()
        let firstID = try #require(reports(first).first?["installationId"])
        let secondID = try #require(reports(reinstalled).first?["installationId"])
        #expect(firstID != secondID)
    }

    @Test("Keeps only the newest undelivered report and retries it when the app next checks")
    func retriesNewestPendingReport() async throws {
        let suite = DefaultsSuite()
        let offline = reportingHarness(suite: suite)
        offline.loader.script { request in
            request.url?.path.hasSuffix("/check") == true
                ? Fixtures.upToDate : StubReply(statusCode: 503, body: Data())
        }
        try await offline.activate()
        await offline.settleLaunchReport()
        #expect(LaunchReportLedger(defaults: suite.defaults).pending?.build == "10")

        offline.activity.set(active: false)

        let updated = reportingHarness(
            suite: suite,
            runningBuild: Fixtures.runningBuild(version: "1.1", build: "20")
        )
        updated.loader.script { request in
            request.url?.path.hasSuffix("/check") == true ? Fixtures.upToDate : nil
        }
        updated.activity.set(active: true)
        try await updated.waitUntil { !updated.loader.calls(to: "launch-reports").isEmpty }
        let held = try #require(updated.loader.calls(to: "launch-reports").first)
        #expect(held.jsonBody["build"] == "20")
        held.fail(URLError(.notConnectedToInternet))
        await updated.settleLaunchReport()
        #expect(LaunchReportLedger(defaults: suite.defaults).pending?.build == "20")

        updated.loader.script { request in
            request.url?.path.hasSuffix("/check") == true ? Fixtures.upToDate : .noContent()
        }
        try await updated.clock.sleepsStarted.wait(untilAtLeast: 1)
        try await updated.advanceToNextPoll()
        await updated.settleLaunchReport()
        let delivered = updated.loader.calls(to: "launch-reports").map { $0.jsonBody["build"] }
        #expect(delivered == ["20", "20"])
        #expect(LaunchReportLedger(defaults: suite.defaults).pending == nil)
    }

    @Test("Keeps a report pending while pkg must connect, then delivers it")
    func pendingWithoutCredential() async throws {
        let harness = reportingHarness()
        harness.credentials.lookup = .notFound
        try await harness.activate()
        await harness.settleLaunchReport()
        #expect(reports(harness).isEmpty)
        #expect(LaunchReportLedger(defaults: harness.suite.defaults).pending != nil)

        harness.credentials.lookup = Fixtures.sharedItem()
        harness.activity.set(active: false)
        try await harness.activate()
        await harness.settleLaunchReport()
        #expect(reports(harness).count == 1)
        #expect(LaunchReportLedger(defaults: harness.suite.defaults).pending == nil)
    }

    @Test("Sends nothing and creates no installation ID when reporting is off")
    func reportingOff() async throws {
        let harness = reportingHarness(reportsLaunches: false)
        try await harness.activate()
        try await harness.advanceToNextPoll()
        harness.activity.set(active: false)
        try await harness.activate()
        #expect(harness.controller.launchReporter.sending == nil)
        #expect(reports(harness).isEmpty)
        #expect(
            harness.suite.defaults.string(forKey: "dev.gotpkg.PkgAppUpdates.installationID") == nil
        )
    }
}
