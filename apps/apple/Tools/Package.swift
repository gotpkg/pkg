// swift-tools-version: 6.4

import PackageDescription

// Host-side tooling for the iOS app: choosing a simulator by its runtime build, and generating
// the pkg server's OpenAPI client. Mise runs it with
// `xcrun swift run --package-path apps/apple/Tools apple-tools <command>`. Nothing here ships in
// an app.
let strict: [SwiftSetting] = [.treatAllWarnings(as: .error)]

let package = Package(
    name: "AppleTools",
    platforms: [.macOS(.v15)],
    products: [
        .executable(name: "apple-tools", targets: ["apple-tools"])
    ],
    dependencies: [
        // Run as `swift run --package-path apps/apple/Tools swift-openapi-generator`; the pin in
        // Package.resolved fixes the generated client's shape.
        .package(url: "https://github.com/apple/swift-openapi-generator", exact: "1.14.4")
    ],
    targets: [
        .target(name: "AppleToolsCore", swiftSettings: strict),
        .executableTarget(
            name: "apple-tools",
            dependencies: ["AppleToolsCore"],
            swiftSettings: strict
        ),
        .testTarget(
            name: "AppleToolsCoreTests",
            dependencies: ["AppleToolsCore"],
            swiftSettings: strict
        ),
    ],
    swiftLanguageModes: [.v6]
)
