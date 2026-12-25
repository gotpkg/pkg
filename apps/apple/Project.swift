import CryptoKit
import Foundation
import ProjectDescription

// The source of truth for Pkg.xcodeproj. `tuist generate --path apps/apple` writes the project
// and Pkg.xcworkspace here (both ignored by Git). Edit this file, never the generated project.
//
// `Pkg` is pkg's iOS app, a thin UIKit shell over packages/apple/PkgApp, with its notification
// service extension `PkgNotificationService`. `UpdatesSample` and `PlainSample` are disposable
// apps for device evidence, with and without PkgAppUpdates. Bundle IDs, the signing team and the
// push environment come from Config/Identity.xcconfig.

let deploymentTarget: DeploymentTargets = .iOS("27.0")

let presenceSchemes = Array(
    (ProcessInfo.processInfo.environment["PKG_PRESENCE_SCHEMES"] ?? "")
        .split(separator: ",").map(String.init).filter { !$0.isEmpty }.prefix(25)
)

func sampleBundleIdentifier() -> String {
    var settings: [String: String] = [:]
    let configDirectory = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
        .appendingPathComponent("Config")
    for name in ["Identity.xcconfig", "Identity.local.xcconfig"] {
        let file = configDirectory.appendingPathComponent(name)
        guard let text = try? String(contentsOf: file, encoding: .utf8) else { continue }
        for line in text.split(whereSeparator: \.isNewline) {
            let parts = line.split(separator: "=", maxSplits: 1)
            guard parts.count == 2 else { continue }
            settings[String(parts[0].trimmingCharacters(in: .whitespaces))] =
                String(parts[1].trimmingCharacters(in: .whitespaces))
        }
    }
    let base = settings["PKG_BUNDLE_ID"] ?? "dev.gotpkg.pkg"
    let sample = settings["PKG_SAMPLE_BUNDLE_ID"] ?? "$(PKG_BUNDLE_ID).updates-sample"
    return sample.replacingOccurrences(of: "$(PKG_BUNDLE_ID)", with: base)
}

func presenceScheme(for bundleID: String) -> String {
    let hash = SHA256.hash(data: Data(bundleID.utf8))
    return "pkg-" + hash.map { String(format: "%02x", $0) }.joined()
}

func infoPlist(displayName: String, _ extra: [String: Plist.Value]) -> InfoPlist {
    .extendingDefault(
        with: [
            "CFBundleDisplayName": .string(displayName),
            // Tuist's default Info.plist hardcodes these; take them from Version.xcconfig.
            "CFBundleShortVersionString": "$(MARKETING_VERSION)",
            "CFBundleVersion": "$(CURRENT_PROJECT_VERSION)",
            "UILaunchScreen": [:],
            // Tuist's default still names armv7; every iOS 27 device is arm64.
            "UIRequiredDeviceCapabilities": ["arm64"],
            "ITSAppUsesNonExemptEncryption": false,
            "UIApplicationSceneManifest": [
                "UIApplicationSupportsMultipleScenes": false,
                "UISceneConfigurations": [
                    "UIWindowSceneSessionRoleApplication": [
                        [
                            "UISceneConfigurationName": "Default Configuration",
                            "UISceneDelegateClassName": "$(PRODUCT_MODULE_NAME).SceneDelegate",
                        ]
                    ]
                ],
            ],
        ].merging(extra) { $1 }
    )
}

let sampleSources: SourceFilesList = ["UpdatesSample/Sources/**"]

let project = Project(
    name: "Pkg",
    packages: [
        .local(path: "../../packages/apple/PkgApp"),
        .local(path: "../../packages/apple/PkgAppUpdates"),
    ],
    settings: .settings(
        base: [
            "SWIFT_VERSION": "6.0",
            "SWIFT_STRICT_CONCURRENCY": "complete",
            "SWIFT_TREAT_WARNINGS_AS_ERRORS": "YES",
            "ASSETCATALOG_COMPILER_GLOBAL_ACCENT_COLOR_NAME": "AccentColor",
        ],
        configurations: [
            .debug(name: "Debug", xcconfig: "Config/Project.xcconfig"),
            .release(name: "Release", xcconfig: "Config/Project.xcconfig"),
        ]
    ),
    targets: [
        .target(
            name: "Pkg",
            destinations: [.iPhone, .iPad],
            product: .app,
            productName: "Pkg",
            bundleId: "$(PKG_BUNDLE_ID)",
            deploymentTargets: deploymentTarget,
            infoPlist: infoPlist(
                displayName: "pkg",
                [
                    // Connection links and the OAuth callback; fixed across builds and servers.
                    "CFBundleURLTypes": [
                        [
                            "CFBundleURLName": "dev.gotpkg.pkg",
                            "CFBundleURLSchemes": Plist.Value.array(
                                (["pkg-server"] + Array(presenceSchemes.prefix(1)))
                                    .map(Plist.Value.string)
                            ),
                        ]
                    ],
                    "LSApplicationQueriesSchemes": Plist.Value.array(
                        presenceSchemes.map(Plist.Value.string)
                    ),
                    "NSCameraUsageDescription": "pkg uses the camera to take your profile photo.",
                    "PkgKeychainGroup": "$(AppIdentifierPrefix)$(PKG_BUNDLE_ID)",
                    "PkgUpdatesKeychainGroup": "$(AppIdentifierPrefix)dev.gotpkg.pkg.updates",
                ]
            ),
            sources: ["iOS/Sources/**"],
            // pkg's license and the third-party notices, which the Acknowledgements screen shows.
            resources: ["Resources/**", "../../LICENSE", "../../THIRD_PARTY_NOTICES.md"],
            entitlements: .file(path: "iOS/Pkg.entitlements"),
            dependencies: [
                .target(name: "PkgNotificationService"),
                .package(product: "PkgDomain"),
                .package(product: "PkgFeature"),
                .package(product: "PkgServices"),
                .package(product: "PkgUIKit"),
                .package(product: "PkgAppUpdates"),
            ]
        ),
        // Opens a new-build notification's sealed details with the content key pkg keeps in its
        // private keychain group, which this extension shares.
        .target(
            name: "PkgNotificationService",
            destinations: [.iPhone, .iPad],
            product: .appExtension,
            bundleId: "$(PKG_BUNDLE_ID).notifications",
            deploymentTargets: deploymentTarget,
            infoPlist: .extendingDefault(with: [
                "CFBundleDisplayName": "pkg",
                "CFBundleShortVersionString": "$(MARKETING_VERSION)",
                "CFBundleVersion": "$(CURRENT_PROJECT_VERSION)",
                "NSExtension": [
                    "NSExtensionPointIdentifier": "com.apple.usernotifications.service",
                    "NSExtensionPrincipalClass": "$(PRODUCT_MODULE_NAME).NotificationService",
                ],
                "PkgKeychainGroup": "$(AppIdentifierPrefix)$(PKG_BUNDLE_ID)",
            ]),
            sources: ["NotificationService/Sources/**"],
            entitlements: .file(path: "NotificationService/NotificationService.entitlements"),
            dependencies: [.package(product: "PkgServices")]
        ),
        // Hosted in the app: UIKit needs a window scene, and the keychain its entitlements.
        .target(
            name: "PkgTests",
            destinations: [.iPhone, .iPad],
            product: .unitTests,
            bundleId: "$(PKG_BUNDLE_ID).tests",
            deploymentTargets: deploymentTarget,
            sources: ["iOS/Tests/**"],
            dependencies: [
                .target(name: "Pkg"),
                .package(product: "PkgTestSupport"),
            ]
        ),
        // pkg's screens over fixture apps and in-memory services, for design review in
        // Simulator (`mise run ios:gallery`). Never shipped.
        .target(
            name: "PkgGallery",
            destinations: [.iPhone, .iPad],
            product: .app,
            bundleId: "$(PKG_BUNDLE_ID).gallery",
            deploymentTargets: deploymentTarget,
            infoPlist: infoPlist(displayName: "pkg Gallery", [:]),
            sources: ["Gallery/Sources/**"],
            resources: ["Resources/**", "../../LICENSE", "../../THIRD_PARTY_NOTICES.md"],
            dependencies: [
                .package(product: "PkgDomain"),
                .package(product: "PkgFeature"),
                .package(product: "PkgUIKit"),
                .package(product: "PkgTestSupport"),
            ]
        ),
        .target(
            name: "UpdatesSample",
            destinations: [.iPhone],
            product: .app,
            bundleId: "$(PKG_SAMPLE_BUNDLE_ID)",
            deploymentTargets: deploymentTarget,
            infoPlist: infoPlist(
                displayName: "Updates Sample",
                [
                    "PkgUpdatesKeychainGroup": "$(AppIdentifierPrefix)dev.gotpkg.pkg.updates",
                    "CFBundleURLTypes": [
                        [
                            "CFBundleURLName": "dev.gotpkg.pkg.updates-sample",
                            "CFBundleURLSchemes": Plist.Value.array([
                                .string(presenceScheme(for: sampleBundleIdentifier()))
                            ]),
                        ]
                    ],
                ]
            ),
            sources: sampleSources,
            entitlements: .file(path: "UpdatesSample/UpdatesSample.entitlements"),
            dependencies: [.package(product: "PkgAppUpdates")],
            settings: .settings(base: [
                "SWIFT_ACTIVE_COMPILATION_CONDITIONS": "$(inherited) PKG_APP_UPDATES"
            ])
        ),
        .target(
            name: "PlainSample",
            destinations: [.iPhone],
            product: .app,
            bundleId: "$(PKG_PLAIN_SAMPLE_BUNDLE_ID)",
            deploymentTargets: deploymentTarget,
            infoPlist: infoPlist(displayName: "Plain Sample", [:]),
            sources: sampleSources
        ),
    ]
)
