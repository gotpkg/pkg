import Foundation
import StoreDomain

/// What this build of pkg says about itself in its Info.plist, from Project.swift's build
/// settings.
struct AppConfiguration {
    /// pkg's own keychain group, where its OAuth tokens and pending sign-in live.
    let privateKeychainGroup: String
    /// The shared group apps embedding `PkgAppUpdates` read.
    let updatesKeychainGroup: String
    /// pkg's bundle identifier, the APNs topic.
    let bundleID: String
    let osVersion: NumericVersion

    init(bundle: Bundle = .main, processInfo: ProcessInfo = .processInfo) {
        func value(_ key: String) -> String {
            guard let value = bundle.object(forInfoDictionaryKey: key) as? String else {
                preconditionFailure("Info.plist lacks \(key); see apps/apple/Project.swift")
            }
            return value
        }
        privateKeychainGroup = value("PkgKeychainGroup")
        updatesKeychainGroup = value("PkgUpdatesKeychainGroup")
        bundleID = bundle.bundleIdentifier ?? ""
        let os = processInfo.operatingSystemVersion
        osVersion = NumericVersion("\(os.majorVersion).\(os.minorVersion).\(os.patchVersion)")!
    }
}
