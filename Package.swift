// swift-tools-version: 6.0

// Lets apps depend on `https://github.com/gotpkg/pkg` for the in-app updates SDK. The SDK's own
// manifest and tests live in packages/apple/PkgAppUpdates.

import PackageDescription

let package = Package(
    name: "pkg",
    platforms: [
        .iOS(.v17)
    ],
    products: [
        .library(name: "PkgAppUpdates", targets: ["PkgAppUpdates"])
    ],
    targets: [
        .target(name: "PkgAppUpdates", path: "packages/apple/PkgAppUpdates/Sources/PkgAppUpdates")
    ],
    swiftLanguageModes: [.v6]
)
