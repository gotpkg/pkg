// swift-tools-version: 6.4

import PackageDescription

// Shared spacing for SwiftUI content and the native UIKit views around it. It imports nothing
// beyond UIKit's geometry types, so every target can depend on it.
let package = Package(
    name: "DesignSystem",
    platforms: [.iOS(.v27)],
    products: [
        .library(name: "DesignSystem", targets: ["DesignSystem"])
    ],
    targets: [
        .target(name: "DesignSystem", swiftSettings: [.treatAllWarnings(as: .error)])
    ],
    swiftLanguageModes: [.v6]
)
