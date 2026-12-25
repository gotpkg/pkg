import CoreGraphics
import Foundation
import PkgDomain

/// Hands a URL to iOS, such as an `itms-services` installation URL.
@MainActor
public protocol URLHandoff: AnyObject {
    /// Whether iOS accepted the URL. Acceptance is not an installation.
    func open(_ url: URL) async -> Bool
}

/// Exact installed-bundle metadata. An unavailable read never establishes absence.
@MainActor
public protocol InstalledBundleInventory: AnyObject {
    func read() async -> InstalledBundleInventoryResult
}

/// Only schemes declared by this build can be queried for negative evidence.
@MainActor
public protocol PresenceSchemeChecking: AnyObject {
    func check(_ scheme: String) -> PresenceSchemeResult
    func open(_ url: URL) async -> Bool
}

/// Reads the SDK's nonsecret record for one server and app identity.
@MainActor
public protocol LocalLaunchRecordReading: AnyObject {
    func read(origin: ServerOrigin, teamID: String, bundleID: String) -> LocalLaunchRecord?
}

/// iOS notification permission.
@MainActor
public protocol NotificationAuthorizing: AnyObject {
    /// Asks for permission when the person has not decided, and returns whether it is granted.
    func requestAuthorization() async throws -> Bool
}

/// APNs registration for this app.
@MainActor
public protocol PushRegistering: AnyObject {
    /// Registers for remote notifications and returns the device token.
    func register() async throws -> Data
}

/// Decodes a photo upright and encodes a cropped square for upload.
public protocol ProfileImageEncoding: Sendable {
    /// The photo with its orientation drawn into its pixels.
    func uprightImage(from data: Data) throws -> CGImage
    /// A JPEG of `crop` at ``ProfileImageCrop/outputSide`` with no metadata, at most
    /// ``ProfileImageCrop/maximumBytes``.
    func jpeg(of image: CGImage, cropping crop: ProfileImageCrop) throws -> Data
}

/// pkg's own update, as the app's in-app updates SDK reports it. The shell supplies it.
@MainActor
public protocol SelfUpdating: AnyObject {
    var summary: SelfUpdateSummary { get }
    func checkForUpdates()
    func installUpdate()
}

public enum SelfUpdateSummary: Equatable, Sendable {
    /// This build cannot check, for example without a signing team; with the reason.
    case unavailable(String)
    case notChecked
    case checking
    case upToDate
    case available(version: String, build: String)
    case installRequested
    /// The SDK cannot use the shared item; pkg must sign in.
    case needsSignIn
    case failed(String)
}
