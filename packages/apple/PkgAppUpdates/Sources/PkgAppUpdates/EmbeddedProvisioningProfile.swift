import Foundation

/// Reads the property list inside the CMS-signed `embedded.mobileprovision` without verifying its signature; iOS
/// already verified it before launching the app.
enum EmbeddedProvisioningProfile {
    static func expirationDate(in bundle: Bundle) -> Date? {
        guard let url = bundle.url(forResource: "embedded", withExtension: "mobileprovision"),
            let profile = try? Data(contentsOf: url)
        else {
            return nil
        }
        return expirationDate(inProfile: profile)
    }

    static func expirationDate(inProfile profile: Data) -> Date? {
        guard let start = profile.range(of: Data("<?xml".utf8)),
            let end = profile.range(
                of: Data("</plist>".utf8),
                in: start.upperBound..<profile.endIndex
            ),
            let plist = try? PropertyListSerialization.propertyList(
                from: profile[start.lowerBound..<end.upperBound],
                format: nil
            ) as? [String: Any]
        else {
            return nil
        }
        return plist["ExpirationDate"] as? Date
    }
}
