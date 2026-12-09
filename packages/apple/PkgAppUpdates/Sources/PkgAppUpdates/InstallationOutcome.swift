/// The result of asking to install an offered release.
public enum InstallationOutcome: Equatable, Sendable {
    /// iOS accepted the installation URL. This does not mean iOS installed the release; the person confirms, and
    /// iOS downloads and validates it, without the app observing those steps.
    case handedOff

    /// iOS did not accept the installation URL.
    case declinedBySystem

    /// No eligible release is available. ``UpdateController/status`` explains why, including when the offer's
    /// profile expired or it needs a newer iOS version than this device runs.
    case unavailable

    /// Another installation request has not finished yet.
    case inProgress

    /// The server refused the request because the offer is no longer current or eligible; the SDK checked again, so
    /// ``UpdateController/status`` shows what the server offers now.
    case offerChanged

    /// The app's ``InstallationPreparation`` threw, so nothing was handed to iOS.
    case preparationFailed

    /// The request was cancelled before reaching iOS: the caller was cancelled, the app resigned active, or the
    /// preparation was cancelled.
    case cancelled

    /// The installation grant could not be obtained.
    case failed(UpdateFailure)
}
