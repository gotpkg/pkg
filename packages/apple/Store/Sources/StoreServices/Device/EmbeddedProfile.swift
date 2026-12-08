import Foundation
import StoreDomain

/// What the running build's embedded provisioning profile says about it.
public enum EmbeddedProfile {
    /// The `aps-environment` entitlement of the profile in `bundle`, which Xcode's export method
    /// sets, or `nil` without a readable profile (a simulator build) or without push.
    public static func pushEnvironment(in bundle: Bundle) -> PushEnvironment? {
        guard let url = bundle.url(forResource: "embedded", withExtension: "mobileprovision"),
            let data = try? Data(contentsOf: url)
        else { return nil }
        return pushEnvironment(inProfile: data)
    }

    /// The `aps-environment` in a profile's bytes: a CMS envelope around an XML property list.
    static func pushEnvironment(inProfile data: Data) -> PushEnvironment? {
        guard let start = data.firstRange(of: Data("<?xml".utf8)),
            let end = data.firstRange(
                of: Data("</plist>".utf8),
                in: start.lowerBound..<data.endIndex
            ),
            let plist = try? PropertyListSerialization.propertyList(
                from: data[start.lowerBound..<end.upperBound],
                format: nil
            ) as? [String: Any],
            let entitlements = plist["Entitlements"] as? [String: Any],
            let environment = entitlements["aps-environment"] as? String
        else { return nil }
        return PushEnvironment(rawValue: environment)
    }
}
