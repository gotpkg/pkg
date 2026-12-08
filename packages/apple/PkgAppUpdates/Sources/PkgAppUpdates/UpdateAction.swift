/// An action an app can offer in its interface.
public enum UpdateAction: Sendable {
    /// Request installation of the offered release with ``UpdateController/requestInstallation()``.
    case installUpdate
    /// Open pkg so it can connect, with ``UpdateController/openPkg()``.
    case openPkg
    /// Check now with ``UpdateController/checkForUpdates()``.
    case checkForUpdates
}

extension UpdateController {
    /// Returns whether an action applies to the current status.
    ///
    /// Installing applies when ``status`` is ``UpdateStatus/updateAvailable(_:)``, opening pkg when it is
    /// ``UpdateStatus/pkgMustConnect(_:)``, and checking always.
    public func isAvailable(_ action: UpdateAction) -> Bool {
        switch (action, status) {
        case (.installUpdate, .updateAvailable), (.openPkg, .pkgMustConnect), (.checkForUpdates, _):
            true
        default:
            false
        }
    }

    /// Returns whether an action can run now: it is available, the app is active, and the same work is not already
    /// in progress.
    public func isEnabled(_ action: UpdateAction) -> Bool {
        guard isActive, isAvailable(action) else { return false }
        switch action {
        case .installUpdate: return !isRequestingInstallation
        case .openPkg: return true
        case .checkForUpdates: return !isChecking
        }
    }

    /// Runs an action and returns when it finishes.
    public func perform(_ action: UpdateAction) async {
        switch action {
        case .installUpdate: await requestInstallation()
        case .openPkg: await openPkg()
        case .checkForUpdates: await checkForUpdates()
        }
    }
}
