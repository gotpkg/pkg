import Foundation
import Testing

@testable import PkgAppUpdates

@Suite("Check response decoding")
struct CheckResponseTests {
    let origin = ServerOrigin(Fixtures.origin)!
    let runningBuild = Fixtures.runningBuild(version: "1.0", build: "10")

    func decode(_ reply: StubReply) throws -> CheckResponse {
        try CheckResponse(decoding: reply.body, origin: origin, runningBuild: runningBuild)
    }

    @Test("Decodes an available release with every member")
    func decodesAvailable() throws {
        let response = try decode(
            Fixtures.check(
                outcome: "available",
                release: Fixtures.release(),
                runningBuildWithdrawn: true
            )
        )
        let expected = UpdateRelease(
            artifactID: "art_2",
            build: "20",
            minimumOSVersion: "17.0",
            notes: "Faster sync.",
            profileExpiresAt: Date(timeIntervalSince1970: 1_800_000_000 + 200 * 86_400),
            publishedAt: try #require(InternetDate.parse("2027-01-15T08:00:00Z")),
            serverOrigin: Fixtures.origin,
            version: "1.1"
        )
        #expect(response.outcome == .available(expected))
        #expect(response.runningBuildWithdrawn)
    }

    @Test("Decodes up to date, unknown app, and both unavailable reasons")
    func decodesOtherOutcomes() throws {
        #expect(try decode(Fixtures.upToDate).status == .upToDate)
        #expect(try decode(Fixtures.check(outcome: "unknown-app")).status == .unknownApp)
        let expired = try decode(
            Fixtures.check(outcome: "unavailable", release: Fixtures.release(), reason: "expired")
        )
        guard case .updateUnavailable(_, .expired) = expired.status else {
            Issue.record("Expected an expired release, got \(expired.status)")
            return
        }
        let newerOS = try decode(
            Fixtures.check(
                outcome: "unavailable",
                release: Fixtures.release(),
                reason: "requires-newer-os"
            )
        )
        guard case .updateUnavailable(_, .requiresNewerOperatingSystem) = newerOS.status else {
            Issue.record("Expected a release needing a newer iOS, got \(newerOS.status)")
            return
        }
    }

    @Test("Keeps unrecognized outcomes and reasons distinct")
    func unrecognizedValues() throws {
        #expect(
            try decode(Fixtures.check(outcome: "paused")).status
                == .failed(.unsupportedOutcome("paused"))
        )
        let reason = try decode(
            Fixtures.check(outcome: "unavailable", release: Fixtures.release(), reason: "region")
        )
        guard case .updateUnavailable(_, .unrecognized("region")) = reason.status else {
            Issue.record("Expected an unrecognized reason, got \(reason.status)")
            return
        }
    }

    @Test("Ignores unknown members")
    func ignoresUnknownMembers() throws {
        let release = Fixtures.release().replacingOccurrences(
            of: "{",
            with: #"{"channel":"beta","size":42,"#
        )
        let reply = StubReply.json(
            #"{"outcome":"available","runningBuildWithdrawn":false,"release":\#(release),"reason":null,"hint":{"x":[1]}}"#
        )
        #expect(try decode(reply).status != .failed(.invalidResponse))
        guard case .updateAvailable = try decode(reply).status else {
            Issue.record("Expected an available release")
            return
        }
    }

    @Test(
        "Rejects missing, mistyped, and inconsistent members",
        arguments: [
            #"{"outcome":"up-to-date","release":null,"reason":null}"#,
            #"{"outcome":"up-to-date","runningBuildWithdrawn":false,"release":null}"#,
            #"{"outcome":"up-to-date","runningBuildWithdrawn":"false","release":null,"reason":null}"#,
            #"{"outcome":"up-to-date","runningBuildWithdrawn":0,"release":null,"reason":null}"#,
            #"{"outcome":1,"runningBuildWithdrawn":false,"release":null,"reason":null}"#,
            #"{"outcome":"available","runningBuildWithdrawn":false,"release":null,"reason":null}"#,
            #"{"outcome":"up-to-date","runningBuildWithdrawn":false,"release":{},"reason":null}"#,
            #"{"outcome":"unavailable","runningBuildWithdrawn":false,"release":\#(Fixtures.release()),"reason":null}"#,
            #"{"outcome":"available","runningBuildWithdrawn":false,"release":\#(Fixtures.release()),"reason":"expired"}"#,
            #"{"outcome":"available","runningBuildWithdrawn":false,"release":\#(Fixtures.release(build: "x")),"reason":null}"#,
            #"{"outcome":"available","runningBuildWithdrawn":false,"release":\#(Fixtures.release(minimumOS: "seventeen")),"reason":null}"#,
            #"{"outcome":"available","runningBuildWithdrawn":false,"release":\#(Fixtures.release(artifactID: "")),"reason":null}"#,
            #"{"outcome":"available","runningBuildWithdrawn":false,"release":\#(Fixtures.release().replacingOccurrences(of: "2027-01-15T08:00:00.000Z", with: "yesterday")),"reason":null}"#,
            #"["up-to-date"]"#,
        ]
    )
    func rejectsInvalid(json: String) {
        #expect(throws: JSONFields.Mismatch.self) { try decode(.json(json)) }
    }

    @Test(
        "Rejects an offer that is not newer than the running build, comparing numerically",
        arguments: [("1.0", "10"), ("1.0", "9"), ("0.9", "99"), ("1", "10.0")]
    )
    func rejectsNotNewer(version: String, build: String) {
        let reply = Fixtures.available(Fixtures.release(version: version, build: build))
        #expect(throws: JSONFields.Mismatch.self) { try decode(reply) }
    }

    @Test("Accepts a numerically newer build that sorts lower as text")
    func numericOrdering() throws {
        let response = try decode(
            Fixtures.available(Fixtures.release(version: "1.0", build: "100"))
        )
        #expect(response.status != .upToDate)
        #expect(NumericVersion("1.10")! > NumericVersion("1.9")!)
        #expect(NumericVersion("2")! == NumericVersion("2.0.0")!)
        #expect(NumericVersion("1.2.3.4") == nil)
        #expect(NumericVersion("1.-2") == nil)
    }
}
