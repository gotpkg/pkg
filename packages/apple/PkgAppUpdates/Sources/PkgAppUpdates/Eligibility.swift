import Foundation

enum Eligibility {
    /// Why a release cannot be installed on this device now, or `nil` when it can.
    static func unavailableReason(
        for release: UpdateRelease,
        now: Date,
        operatingSystem: OperatingSystem
    ) -> UpdateUnavailableReason? {
        if release.profileExpiresAt <= now {
            return .expired
        }
        guard let minimum = NumericVersion(release.minimumOSVersion),
            minimum <= operatingSystem.numericVersion
        else {
            return .requiresNewerOperatingSystem
        }
        return nil
    }
}
