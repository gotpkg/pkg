import Foundation

/// The iOS version the app runs on.
struct OperatingSystem: Sendable {
    let numericVersion: NumericVersion
    let version: String

    init(_ version: OperatingSystemVersion) {
        numericVersion = NumericVersion(
            major: version.majorVersion,
            minor: version.minorVersion,
            patch: version.patchVersion
        )
        self.version = "\(version.majorVersion).\(version.minorVersion).\(version.patchVersion)"
    }
}
