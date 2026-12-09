/// Work an app performs before the SDK hands an automatic installation request to iOS.
///
/// Save anything the person would lose if iOS replaced the app. Throw, or let the task be cancelled, to stop the
/// request; nothing is handed to iOS in that case.
public typealias InstallationPreparation = @MainActor @Sendable () async throws -> Void

/// Whether the SDK installs only on request or also prompts once for each new release.
public enum InstallationMode: Sendable {
    /// Requests installation only when the app calls ``UpdateController/requestInstallation()``.
    case manual

    /// Also asks iOS to prompt once for each new eligible release while the app is active.
    ///
    /// The SDK records each prompted release, keyed by server origin, bundle identifier, and artifact ID, before
    /// calling `preparation`. A release is never prompted automatically twice, even if the person dismisses the iOS
    /// prompt or the preparation fails; ``UpdateController/requestInstallation()`` remains available.
    case automatic(preparation: InstallationPreparation? = nil)
}
