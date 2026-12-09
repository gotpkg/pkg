import Observation
import UIKit

/// An observation started with ``UpdateController/observe(_:)``. It ends when cancelled or deallocated.
@MainActor
public final class UpdateObservation {
    private(set) var isCancelled = false

    init() {}

    /// Stops calling the observation's handler.
    public func cancel() {
        isCancelled = true
    }
}

extension UpdateController {
    /// Calls a handler now and again after each change to the controller properties it reads.
    ///
    /// Use it to update UIKit controls on iOS 17, where UIKit does not track Observation automatically. The handler
    /// runs on the main actor, after the change, and stops when the returned observation is cancelled or
    /// deallocated; retain it while the controls are visible.
    ///
    /// - Parameter handler: Reads the controller and updates controls.
    /// - Returns: The observation to retain.
    public func observe(_ handler: @escaping @MainActor (UpdateController) -> Void)
        -> UpdateObservation
    {
        let observation = UpdateObservation()
        track(handler, while: observation)
        return observation
    }

    /// Creates a `UIAction` that performs an ``UpdateAction``.
    ///
    /// Set the enabled state of the control that holds it from ``isEnabled(_:)``, for example in ``observe(_:)``.
    ///
    /// - Parameters:
    ///   - action: The action to perform.
    ///   - title: The action's title, in the app's own words.
    ///   - image: The action's image.
    public func makeAction(for action: UpdateAction, title: String, image: UIImage? = nil)
        -> UIAction
    {
        UIAction(title: title, image: image) { [weak self] _ in
            Task { await self?.perform(action) }
        }
    }

    private func track(
        _ handler: @escaping @MainActor (UpdateController) -> Void,
        while observation: UpdateObservation
    ) {
        withObservationTracking {
            handler(self)
        } onChange: { [weak self, weak observation] in
            Task { @MainActor in
                guard let self, let observation, !observation.isCancelled else { return }
                self.track(handler, while: observation)
            }
        }
    }
}
