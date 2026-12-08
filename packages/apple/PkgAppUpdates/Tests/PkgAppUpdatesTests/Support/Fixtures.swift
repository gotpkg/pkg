import Foundation

@testable import PkgAppUpdates

enum Fixtures {
    static let origin = URL(string: "https://apps.example.com")!
    static let otherOrigin = URL(string: "https://other.example.com")!
    static let accessGroup = "ABCDE12345.dev.gotpkg.store.updates"
    static let bundleIdentifier = "com.example.boxie"
    static let secret = "pkgu_c2VjcmV0LXZhbHVlLWZvci10ZXN0cw"

    static func sharedItem(
        origin: String = "https://apps.example.com",
        protocolVersion: String = "1",
        credential: String = secret,
        expiresAt: Date = Date(timeIntervalSince1970: 1_800_000_000 + 30 * 86_400)
    ) -> SharedItemLookup {
        .found(
            Data(
                #"""
                {"origin":"\#(origin)","protocolVersion":\#(protocolVersion),"credential":"\#(credential)","expiresAt":"\#(timestamp(expiresAt))"}
                """#.utf8
            )
        )
    }

    static func release(
        artifactID: String = "art_2",
        version: String = "1.1",
        build: String = "20",
        minimumOS: String = "17.0",
        profileExpiresAt: Date = Date(timeIntervalSince1970: 1_800_000_000 + 200 * 86_400),
        notes: String = "Faster sync."
    ) -> String {
        #"""
        {"artifactId":"\#(artifactID)","version":"\#(version)","build":"\#(build)","minimumOS":"\#(minimumOS)","publishedAt":"2027-01-15T08:00:00.000Z","profileExpiresAt":"\#(timestamp(profileExpiresAt))","notes":"\#(notes)"}
        """#
    }

    static func check(
        outcome: String,
        release: String? = nil,
        reason: String? = nil,
        runningBuildWithdrawn: Bool = false
    ) -> StubReply {
        .json(
            #"""
            {"outcome":"\#(outcome)","runningBuildWithdrawn":\#(runningBuildWithdrawn),"release":\#(release ?? "null"),"reason":\#(reason.map { "\"\($0)\"" } ?? "null")}
            """#
        )
    }

    static func available(_ release: String = Fixtures.release()) -> StubReply {
        check(outcome: "available", release: release)
    }

    static var upToDate: StubReply {
        check(outcome: "up-to-date")
    }

    static func grant(manifestOrigin: String = "https://apps.example.com") -> StubReply {
        let manifest = "\(manifestOrigin)/dl/dG9rZW4/manifest.plist"
        let encoded = manifest.addingPercentEncoding(withAllowedCharacters: .alphanumerics)!
        return .json(
            #"{"itmsServicesUrl":"itms-services://?action=download-manifest&url=\#(encoded)","expiresAt":"2027-01-15T08:15:00Z"}"#,
            statusCode: 201
        )
    }

    static func runningBuild(version: String = "1.0", build: String = "10") -> RunningBuild {
        try! RunningBuild(
            bundleIdentifier: bundleIdentifier,
            version: version,
            build: build,
            profileExpiresAt: nil
        )
    }

    static func timestamp(_ date: Date) -> String {
        date.formatted(.iso8601)
    }
}
