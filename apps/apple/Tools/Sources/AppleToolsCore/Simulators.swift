import Foundation

/// A simulator runtime from `xcrun simctl list runtimes --json`.
public struct SimulatorRuntime: Decodable, Equatable, Sendable {
    /// Shared by every build of one version, such as `com.apple.CoreSimulator.SimRuntime.iOS-27-0`.
    public let identifier: String
    /// The exact build, such as `24A434`.
    public let buildversion: String
    public let bundlePath: String
    public let isAvailable: Bool
}

/// A simulator device from `xcrun simctl list devices --json`.
public struct SimulatorDevice: Decodable, Equatable, Sendable {
    public let udid: String
    public let name: String
    public let state: String
    public let isAvailable: Bool

    public var isBooted: Bool { state == "Booted" }
}

/// Chooses the simulator a test run uses by the exact runtime build it must run on.
///
/// Several builds of one iOS version (a beta, a release candidate, the release) share a runtime
/// identifier, so a device listed under `iOS-27-0` says nothing about its build. The tool keeps
/// its own device per build, named after it, and checks the build after booting it.
public enum Simulators {
    private struct RuntimeListing: Decodable {
        let runtimes: [SimulatorRuntime]
    }

    private struct DeviceListing: Decodable {
        let devices: [String: [SimulatorDevice]]
    }

    /// The available runtime whose build is exactly `build`.
    public static func runtime(build: String, in listing: Data) throws -> SimulatorRuntime? {
        try JSONDecoder().decode(RuntimeListing.self, from: listing).runtimes
            .first { $0.buildversion == build && $0.isAvailable }
    }

    /// The name of the tool's device of `deviceType` (such as `iPhone 17`) for `build`.
    public static func deviceName(deviceType: String, build: String) -> String {
        "pkg \(deviceType) (\(build))"
    }

    /// The available device named `name` listed under `runtime`'s identifier.
    public static func device(
        named name: String,
        on runtime: SimulatorRuntime,
        in listing: Data
    ) throws -> SimulatorDevice? {
        try JSONDecoder().decode(DeviceListing.self, from: listing)
            .devices[runtime.identifier]?
            .first { $0.name == name && $0.isAvailable }
    }
}
