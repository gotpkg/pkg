import Configurable
import DesignSystem
import Layout
import UIKit

/// The few control styles the store screens share.
@MainActor
enum Controls {
    static func button(
        _ title: String,
        style: UIButton.Configuration = .filled(),
        identifier: String,
        action: @escaping @MainActor () -> Void
    ) -> UIButton {
        var configuration = style
        configuration.title = title
        return UIButton(configuration: configuration, primaryAction: UIAction { _ in action() })
            .configure { $0.accessibilityIdentifier = identifier }
    }

    static func label(
        _ style: UIFont.TextStyle = .body,
        color: UIColor = .label,
        identifier: String? = nil
    ) -> UILabel {
        UILabel().configure {
            $0.font = .preferredFont(forTextStyle: style)
            $0.adjustsFontForContentSizeCategory = true
            $0.textColor = color
            $0.numberOfLines = 0
            $0.accessibilityIdentifier = identifier
        }
    }

    /// A vertical stack in a scroll view that fills `controller`'s view, for form-like screens.
    static func scrollingStack(in controller: UIViewController, stack: UIStackView) {
        let scroll = UIScrollView().configure {
            $0.alwaysBounceVertical = true
            $0.keyboardDismissMode = .interactive
        }
        controller.view.addSubview(scroll)
        scroll.addSubview(stack)
        scroll.pin(to: controller.view)
        stack.layout {
            $0.topAnchor == scroll.contentLayoutGuide.topAnchor + Spacing.relaxed
            $0.bottomAnchor == scroll.contentLayoutGuide.bottomAnchor - Spacing.relaxed
            // Explicit insets rather than layout margins, whose default iOS 27.1 changed to zero.
            $0.leadingAnchor == controller.view.safeAreaLayoutGuide.leadingAnchor + Spacing.relaxed
            $0.trailingAnchor == controller.view.safeAreaLayoutGuide.trailingAnchor
                - Spacing.relaxed
        }
    }

    static func alert(title: String, message: String, onDismiss: @escaping @MainActor () -> Void)
        -> UIAlertController
    {
        UIAlertController(title: title, message: message, preferredStyle: .alert).configure {
            $0.addAction(UIAlertAction(title: "OK", style: .default) { _ in onDismiss() })
        }
    }
}

extension UIViewController {
    /// The controller on top of everything this one presents, for presenting over it.
    var topmostPresented: UIViewController {
        presentedViewController?.topmostPresented ?? self
    }
}
