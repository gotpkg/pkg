// swift-tools-version: 6.0

import PackageDescription

let package = Package(
    name: "PkgAppUpdates",
    platforms: [
        .iOS(.v17)
    ],
    products: [
        .library(name: "PkgAppUpdates", targets: ["PkgAppUpdates"])
    ],
    targets: [
        .target(name: "PkgAppUpdates"),
        .testTarget(name: "PkgAppUpdatesTests", dependencies: ["PkgAppUpdates"]),
    ],
    swiftLanguageModes: [.v6]
)
