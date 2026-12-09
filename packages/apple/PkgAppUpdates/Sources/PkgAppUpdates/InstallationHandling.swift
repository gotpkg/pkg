import Foundation
import UIKit

/// Hands URLs to iOS: installation URLs, and the link that opens pkg.
///
/// The default, ``ApplicationInstallationHandler``, calls `UIApplication.open(_:options:)`. Supply another handler
/// to test without opening anything.
@MainActor
public protocol InstallationHandling {
    /// Asks iOS to open a URL.
    ///
    /// - Returns: Whether iOS accepted the URL. For an installation URL this is not evidence of installation.
    func open(_ url: URL) async -> Bool
}

/// Opens URLs with `UIApplication`.
public struct ApplicationInstallationHandler: InstallationHandling {
    /// Creates a handler.
    public init() {}

    /// Asks `UIApplication` to open the URL.
    public func open(_ url: URL) async -> Bool {
        await UIApplication.shared.open(url)
    }
}
