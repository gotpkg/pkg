import Foundation
import Testing

@testable import PkgAppUpdates

@MainActor
@Suite("Check lifecycle", .timeLimit(.minutes(1)))
struct CheckLifecycleTests {
    @Test("Checks nothing while inactive, even when asked")
    func onlyWhileActive() async throws {
        let harness = Harness()
        harness.loader.script { _ in Fixtures.upToDate }
        await harness.controller.checkForUpdates()
        #expect(harness.loader.allCalls.isEmpty)
        #expect(harness.controller.status == .notChecked)
        #expect(!harness.controller.isEnabled(.checkForUpdates))
    }

    @Test("Checks when the app becomes active and applies the result")
    func checksOnActivation() async throws {
        let harness = Harness()
        harness.loader.script { _ in Fixtures.upToDate }
        try await harness.activate()
        #expect(harness.loader.calls(to: "check").count == 1)
        #expect(harness.controller.status == .upToDate)
        #expect(!harness.controller.isChecking)
    }

    @Test("Concurrent checks share one request")
    func coalescesChecks() async throws {
        let harness = Harness()
        harness.activity.set(active: true)
        let call = try await harness.loader.call(0)
        #expect(harness.controller.isChecking)
        let first = Task { await harness.controller.checkForUpdates() }
        let second = Task { await harness.controller.checkForUpdates() }
        try await harness.waitUntil { harness.checkWaiterCount == 3 }
        call.reply(Fixtures.upToDate)
        await first.value
        await second.value
        #expect(harness.loader.allCalls.count == 1)
        #expect(harness.controller.status == .upToDate)
    }

    @Test(
        "A cancelled caller stops waiting at once and the unshared request is cancelled and discarded"
    )
    func callerCancellation() async throws {
        let harness = Harness(suite: DefaultsSuite())
        harness.activity.set(active: true)
        let pollCall = try await harness.loader.call(0)
        pollCall.reply(Fixtures.upToDate)
        try await harness.clock.sleepsStarted.wait(untilAtLeast: 1)

        let caller = Task { await harness.controller.checkForUpdates() }
        let call = try await harness.loader.call(1)
        caller.cancel()
        await caller.value
        try await call.cancelled.wait(untilAtLeast: 1)
        #expect(!harness.controller.isChecking)
        #expect(harness.controller.status == .upToDate)
    }

    @Test("Cancelling one caller leaves the shared request running for the others")
    func partialCancellation() async throws {
        let harness = Harness()
        harness.activity.set(active: true)
        let call = try await harness.loader.call(0)
        let cancelledCaller = Task { await harness.controller.checkForUpdates() }
        cancelledCaller.cancel()
        await cancelledCaller.value
        #expect(call.cancelled.count == 0)
        call.reply(Fixtures.check(outcome: "unknown-app"))
        try await harness.clock.sleepsStarted.wait(untilAtLeast: 1)
        #expect(harness.controller.status == .unknownApp)
    }

    @Test("Discards a result that arrives after the app resigned active, even after reactivation")
    func discardsStaleResults() async throws {
        let harness = Harness()
        harness.loader.ignoreCancellation()
        harness.activity.set(active: true)
        let staleCall = try await harness.loader.call(0)
        let staleCheck = try #require(harness.controller.checkOperation?.task)
        harness.activity.set(active: false)
        #expect(!harness.controller.isChecking)
        harness.activity.set(active: true)
        let currentCall = try await harness.loader.call(1)

        staleCall.reply(Fixtures.available())
        await staleCheck.value
        #expect(harness.controller.status == .notChecked)
        #expect(harness.controller.isChecking)

        currentCall.reply(Fixtures.upToDate)
        try await harness.clock.sleepsStarted.wait(untilAtLeast: 1)
        #expect(harness.controller.status == .upToDate)
    }

    @Test("Discards a result that finishes while the app is inactive")
    func discardsResultWhileInactive() async throws {
        let harness = Harness()
        harness.loader.ignoreCancellation()
        harness.activity.set(active: true)
        let call = try await harness.loader.call(0)
        let check = try #require(harness.controller.checkOperation?.task)
        harness.activity.set(active: false)
        try await call.cancelled.wait(untilAtLeast: 1)
        call.reply(Fixtures.available())
        await check.value
        #expect(harness.controller.status == .notChecked)
    }

    @Test("Checks again after each interval while active, and stops when inactive")
    func pollsAtInterval() async throws {
        let harness = Harness()
        harness.loader.script { _ in Fixtures.upToDate }
        try await harness.activate()
        try await harness.advanceToNextPoll()
        try await harness.advanceToNextPoll()
        #expect(harness.loader.calls(to: "check").count == 3)

        harness.activity.set(active: false)
        #expect(harness.clock.pendingSleepCount == 0)
        harness.clock.advance(by: .seconds(3600))
        #expect(harness.loader.calls(to: "check").count == 3)
    }

    @Test("Does not check before the interval has passed")
    func waitsForInterval() async throws {
        let harness = Harness()
        harness.loader.script { _ in Fixtures.upToDate }
        try await harness.activate()
        harness.clock.advance(by: .seconds(899))
        #expect(harness.clock.pendingSleepCount == 1)
        try await harness.advanceToNextPoll(by: .seconds(1))
        #expect(harness.loader.calls(to: "check").count == 2)
    }

    @Test("Honors Retry-After: no request before that time, then polling resumes")
    func honorsRetryAfter() async throws {
        let harness = Harness()
        let loader = harness.loader
        loader.script { _ in
            loader.allCalls.count == 1
                ? StubReply(statusCode: 429, body: Data(), headers: ["Retry-After": "3600"])
                : Fixtures.upToDate
        }
        try await harness.activate()
        let retryAt = harness.clock.now.addingTimeInterval(3600)
        #expect(harness.controller.status == .failed(.serviceUnavailable(retryAfter: retryAt)))

        await harness.controller.checkForUpdates()
        harness.activity.set(active: false)
        try await harness.activate()
        harness.clock.advance(by: .seconds(900))
        #expect(harness.clock.pendingSleepCount == 1)
        #expect(harness.loader.allCalls.count == 1)

        try await harness.advanceToNextPoll(by: .seconds(2700))
        #expect(harness.loader.allCalls.count == 2)
        #expect(harness.controller.status == .upToDate)
    }

    @Test("Treats 503 like 429 and an unusable Retry-After as no deadline")
    func serviceUnavailable() async throws {
        let harness = Harness()
        harness.loader.script { _ in
            StubReply(statusCode: 503, body: Data(), headers: ["Retry-After": "soon"])
        }
        try await harness.activate()
        #expect(harness.controller.status == .failed(.serviceUnavailable(retryAfter: nil)))
        await harness.controller.checkForUpdates()
        #expect(harness.loader.allCalls.count == 2)
    }

    @Test("Rejects a response larger than 256 KiB")
    func rejectsOversizedResponse() async throws {
        let harness = Harness()
        let padding = String(repeating: " ", count: 256 * 1024)
        harness.loader.script { _ in
            .json(
                #"{"outcome":"up-to-date","runningBuildWithdrawn":false,"release":null,"reason":null}"#
                    + padding
            )
        }
        try await harness.activate()
        #expect(harness.controller.status == .failed(.responseTooLarge))
    }

    @Test("Reports malformed responses and unexpected statuses as failures")
    func reportsFailures() async throws {
        let harness = Harness()
        harness.loader.script { _ in
            .json(
                #"{"outcome":"up-to-date","outcome":"up-to-date","runningBuildWithdrawn":false,"release":null,"reason":null}"#
            )
        }
        try await harness.activate()
        #expect(harness.controller.status == .failed(.invalidResponse))

        harness.loader.script { _ in StubReply(statusCode: 500, body: Data("oops".utf8)) }
        await harness.controller.checkForUpdates()
        #expect(
            harness.controller.status
                == .failed(.unexpectedResponse(statusCode: 500, problemCode: nil))
        )

        harness.loader.script { _ in nil }
        let caller = Task { await harness.controller.checkForUpdates() }
        try await harness.loader.call(2).fail(URLError(.notConnectedToInternet))
        await caller.value
        #expect(harness.controller.status == .failed(.connectionFailed))
    }

    @Test("Reports a withdrawn running build without requesting anything else")
    func withdrawnRunningBuild() async throws {
        let harness = Harness()
        harness.loader.script { _ in
            Fixtures.check(
                outcome: "available",
                release: Fixtures.release(),
                runningBuildWithdrawn: true
            )
        }
        try await harness.activate()
        #expect(harness.controller.isRunningBuildWithdrawn)
        #expect(harness.controller.availableRelease?.artifactID == "art_2")
        #expect(harness.loader.calls(to: "grants").isEmpty)
        #expect(harness.handler.openedURLs.isEmpty)
    }

    @Test("Never requests a grant while polling")
    func noGrantsDuringPolling() async throws {
        let harness = Harness()
        harness.loader.script { _ in Fixtures.available() }
        try await harness.activate()
        try await harness.advanceToNextPoll()
        try await harness.advanceToNextPoll()
        #expect(harness.loader.calls(to: "check").count == 3)
        #expect(harness.loader.calls(to: "grants").isEmpty)
    }
}
