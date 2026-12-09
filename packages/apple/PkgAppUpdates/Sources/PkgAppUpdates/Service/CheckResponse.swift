import Foundation

/// A decoded answer to an update check.
struct CheckResponse: Equatable, Sendable {
    let outcome: Outcome
    let runningBuildWithdrawn: Bool

    enum Outcome: Equatable, Sendable {
        case available(UpdateRelease)
        case unavailable(UpdateRelease, UpdateUnavailableReason)
        case unknownApp
        case unrecognized(String)
        case upToDate
    }

    var status: UpdateStatus {
        switch outcome {
        case .available(let release): .updateAvailable(release)
        case .unavailable(let release, let reason): .updateUnavailable(release, reason)
        case .unknownApp: .unknownApp
        case .unrecognized(let outcome): .failed(.unsupportedOutcome(outcome))
        case .upToDate: .upToDate
        }
    }

    /// Decodes a check response, requiring every documented member and a release newer than the running build.
    init(decoding body: Data, origin: ServerOrigin, runningBuild: RunningBuild) throws(JSONFields
        .Mismatch)
    {
        let fields = try JSONFields(parsing: body)
        let outcome = try fields.string("outcome")
        let release = try fields.nullableObject("release")
        let reason = try fields.nullableString("reason")
        runningBuildWithdrawn = try fields.bool("runningBuildWithdrawn")
        switch (outcome, release, reason) {
        case ("up-to-date", nil, nil):
            self.outcome = .upToDate
        case ("unknown-app", nil, nil):
            self.outcome = .unknownApp
        case ("available", let release?, nil):
            self.outcome = .available(
                try Self.newerRelease(release, origin: origin, runningBuild: runningBuild)
            )
        case ("unavailable", let release?, let reason?):
            self.outcome = .unavailable(
                try Self.newerRelease(release, origin: origin, runningBuild: runningBuild),
                Self.unavailableReason(reason)
            )
        case ("up-to-date", _, _), ("unknown-app", _, _), ("available", _, _),
            ("unavailable", _, _):
            throw JSONFields.Mismatch()
        default:
            self.outcome = .unrecognized(outcome)
        }
    }

    private static func newerRelease(
        _ fields: JSONFields,
        origin: ServerOrigin,
        runningBuild: RunningBuild
    ) throws(JSONFields.Mismatch) -> UpdateRelease {
        let release = UpdateRelease(
            artifactID: try fields.string("artifactId"),
            build: try fields.string("build"),
            minimumOSVersion: try fields.string("minimumOS"),
            notes: try fields.string("notes"),
            profileExpiresAt: try fields.date("profileExpiresAt"),
            publishedAt: try fields.date("publishedAt"),
            serverOrigin: origin.url,
            version: try fields.string("version")
        )
        guard !release.artifactID.isEmpty,
            NumericVersion(release.minimumOSVersion) != nil,
            runningBuild.isOlder(than: release)
        else {
            throw JSONFields.Mismatch()
        }
        return release
    }

    private static func unavailableReason(_ reason: String) -> UpdateUnavailableReason {
        switch reason {
        case "expired": .expired
        case "requires-newer-os": .requiresNewerOperatingSystem
        default: .unrecognized(reason)
        }
    }
}
