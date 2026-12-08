import SwiftUI

/// A button that performs an ``UpdateAction`` and disables itself while the action cannot run.
///
/// The app supplies the label and decides where, and whether, to show the button; use
/// ``UpdateController/isAvailable(_:)`` to show it only when the action applies.
public struct UpdateActionButton<Label: View>: View {
    private let action: UpdateAction
    private let controller: UpdateController
    private let label: Label

    /// Creates a button for an action.
    ///
    /// - Parameters:
    ///   - action: The action the button performs.
    ///   - controller: The controller that performs it.
    ///   - label: The button's label.
    public init(
        _ action: UpdateAction,
        controller: UpdateController,
        @ViewBuilder label: () -> Label
    ) {
        self.action = action
        self.controller = controller
        self.label = label()
    }

    /// The button.
    public var body: some View {
        Button {
            Task { await controller.perform(action) }
        } label: {
            label
        }
        .disabled(!controller.isEnabled(action))
    }
}
