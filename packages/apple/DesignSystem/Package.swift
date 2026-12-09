// swift-tools-version: 6.4

import PackageDescription

// pkg's look, shared by SwiftUI content and the native UIKit views around it: spacing, the brand
// palette, Barlow for display type, and the wordmark.
let package = Package(
    name: "DesignSystem",
    platforms: [.iOS(.v27)],
    products: [
        .library(name: "DesignSystem", targets: ["DesignSystem"])
    ],
    targets: [
        .target(
            name: "DesignSystem",
            resources: [.process("Resources")],
            swiftSettings: [.treatAllWarnings(as: .error)]
        )
    ],
    swiftLanguageModes: [.v6]
)
