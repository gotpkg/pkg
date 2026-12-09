import Configurable
import DesignSystem
import Layout
import SwiftUI
import UIKit

/// The few control styles pkg's screens share.
@MainActor
enum Controls {
    /// The screen's one primary action: a large yellow capsule with ink type.
    static func primaryButton(
        _ title: String,
        identifier: String,
        action: @escaping @MainActor () -> Void
    ) -> UIButton {
        var configuration = UIButton.Configuration.filled()
        configuration.title = title
        configuration.cornerStyle = .capsule
        configuration.baseBackgroundColor = Palette.yellow
        configuration.baseForegroundColor = Palette.onYellow
        configuration.contentInsets = NSDirectionalEdgeInsets(
            top: 15,
            leading: 24,
            bottom: 15,
            trailing: 24
        )
        configuration.titleTextAttributesTransformer = UIConfigurationTextAttributesTransformer {
            var attributes = $0
            attributes.font = UIFont.preferredFont(forTextStyle: .body).bold
            attributes.foregroundColor = Palette.onYellow
            return attributes
        }
        let button = UIButton(
            configuration: configuration,
            primaryAction: UIAction { _ in action() }
        )
        button.accessibilityIdentifier = identifier
        // A dimmed yellow turns olive on ink, so a disabled button is a plain gray capsule.
        button.configurationUpdateHandler = { button in
            button.configuration?.background.backgroundColor =
                button.isEnabled ? Palette.yellow : Palette.fill
            button.configuration?.titleTextAttributesTransformer =
                UIConfigurationTextAttributesTransformer { [isEnabled = button.isEnabled] in
                    var attributes = $0
                    attributes.font = UIFont.preferredFont(forTextStyle: .body).bold
                    attributes.foregroundColor =
                        isEnabled ? Palette.onYellow : Palette.tertiaryLabel
                    return attributes
                }
        }
        return button
    }

    /// A row's capsule action, as the app's lists draw theirs: a yellow tint with yellow type when
    /// it is the thing to do, otherwise a gray fill with tint-colored type.
    static func capsuleButton(
        _ title: String,
        prominent: Bool,
        action: @escaping @MainActor () -> Void
    ) -> UIButton {
        var configuration = UIButton.Configuration.filled()
        configuration.title = title
        configuration.cornerStyle = .capsule
        configuration.baseBackgroundColor =
            prominent ? Palette.yellow.withAlphaComponent(0.2) : Palette.fill
        configuration.baseForegroundColor = Palette.tint
        configuration.contentInsets = NSDirectionalEdgeInsets(
            top: 6,
            leading: 16,
            bottom: 6,
            trailing: 16
        )
        configuration.titleTextAttributesTransformer = UIConfigurationTextAttributesTransformer {
            var attributes = $0
            attributes.font = UIFont.preferredFont(forTextStyle: .subheadline).bold
            return attributes
        }
        return UIButton(configuration: configuration, primaryAction: UIAction { _ in action() })
    }

    /// A secondary action in tint-colored type, without a background.
    static func plainButton(
        _ title: String,
        identifier: String,
        action: @escaping @MainActor () -> Void
    ) -> UIButton {
        var configuration = UIButton.Configuration.plain()
        configuration.title = title
        configuration.baseForegroundColor = Palette.tint
        configuration.titleTextAttributesTransformer = UIConfigurationTextAttributesTransformer {
            var attributes = $0
            attributes.font = UIFont.preferredFont(forTextStyle: .body).semibold
            return attributes
        }
        return UIButton(configuration: configuration, primaryAction: UIAction { _ in action() })
            .configure { $0.accessibilityIdentifier = identifier }
    }

    static func label(
        _ style: UIFont.TextStyle = .body,
        color: UIColor = Palette.label,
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

    /// A label in pkg's display face.
    static func displayLabel(_ size: CGFloat, identifier: String? = nil) -> UILabel {
        UILabel().configure {
            $0.font = Typography.display(size)
            $0.adjustsFontForContentSizeCategory = true
            $0.textColor = Palette.label
            $0.numberOfLines = 0
            $0.accessibilityIdentifier = identifier
            $0.accessibilityTraits = .header
        }
    }

    /// The wordmark at `height`, keeping its proportions.
    static func wordmark(height: CGFloat) -> UIImageView {
        let image = Wordmark.image
        let ratio = (image?.size.width ?? 767) / (image?.size.height ?? 482)
        let view = UIImageView(image: image)
        view.contentMode = .scaleAspectFit
        view.accessibilityLabel = "pkg"
        view.isAccessibilityElement = true
        return view.frame(width: height * ratio, height: height)
    }

    /// A vertical stack in a scroll view that fills `controller`'s view, for form-like screens,
    /// in a centered column no wider than a comfortable reading width. The footer, the screen's
    /// actions, stays at the bottom within reach of a thumb and above the keyboard.
    static func scrollingStack(in controller: UIViewController, stack: UIStackView, footer: UIView)
    {
        let view = controller.view!
        let scroll = UIScrollView().configure {
            $0.alwaysBounceVertical = true
            $0.keyboardDismissMode = .interactive
        }
        view.addSubview(scroll)
        view.addSubview(footer)
        scroll.addSubview(stack)
        scroll.layout {
            $0.topAnchor == view.topAnchor
            $0.leadingAnchor == view.leadingAnchor
            $0.trailingAnchor == view.trailingAnchor
            $0.bottomAnchor == footer.topAnchor - Spacing.standard
        }
        // Short content sits in the middle of the space above the actions; long content scrolls.
        let content = scroll.contentLayoutGuide
        let fillsFrame = content.heightAnchor.constraint(
            equalTo: scroll.frameLayoutGuide.heightAnchor
        )
        fillsFrame.priority = .defaultLow
        NSLayoutConstraint.activate([
            content.heightAnchor.constraint(
                greaterThanOrEqualTo: scroll.frameLayoutGuide.heightAnchor
            ),
            fillsFrame,
        ])
        stack.layout {
            $0.topAnchor >= scroll.contentLayoutGuide.topAnchor + Spacing.relaxed
            $0.bottomAnchor <= scroll.contentLayoutGuide.bottomAnchor - Spacing.relaxed
            ($0.centerYAnchor == scroll.contentLayoutGuide.centerYAnchor) ~ .defaultHigh
        }
        readableColumn(stack, in: view)
        readableColumn(footer, in: view)
        footer.layout {
            $0.bottomAnchor == view.keyboardLayoutGuide.topAnchor - Spacing.relaxed
        }
    }

    private static func readableColumn(_ column: UIView, in view: UIView) {
        let safeArea = view.safeAreaLayoutGuide
        column.layout {
            $0.centerXAnchor == safeArea.centerXAnchor
            $0.widthAnchor <= 480
            // Explicit insets rather than layout margins, whose default iOS 27.1 changed to zero.
            $0.leadingAnchor >= safeArea.leadingAnchor + Spacing.relaxed
            $0.trailingAnchor <= safeArea.trailingAnchor - Spacing.relaxed
            // Above the labels' compression resistance, so long text never narrows the column.
            ($0.widthAnchor == safeArea.widthAnchor - 2 * Spacing.relaxed) ~ .init(999)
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

extension UIView {
    /// Fills `controller`'s view top to bottom, and its safe area side to side, so content never
    /// runs under a side strip such as the folding iPhone's.
    func fill(_ controller: UIViewController) {
        let safeArea = controller.view.safeAreaLayoutGuide
        layout {
            $0.topAnchor == controller.view.topAnchor
            $0.bottomAnchor == controller.view.bottomAnchor
            $0.leadingAnchor == safeArea.leadingAnchor
            $0.trailingAnchor == safeArea.trailingAnchor
        }
    }

    func firstDescendant<View: UIView>(of type: View.Type) -> View? {
        for subview in subviews {
            if let match = subview as? View ?? subview.firstDescendant(of: type) { return match }
        }
        return nil
    }
}

extension UIFont {
    var bold: UIFont { withTraits(.traitBold) }

    var semibold: UIFont {
        UIFont.systemFont(ofSize: pointSize, weight: .semibold)
    }

    private func withTraits(_ traits: UIFontDescriptor.SymbolicTraits) -> UIFont {
        fontDescriptor.withSymbolicTraits(traits).map { UIFont(descriptor: $0, size: pointSize) }
            ?? self
    }
}

extension UIViewController {
    /// Hands the scroll view inside hosted SwiftUI content to the navigation bar, so the bar's
    /// scroll edge effect keeps its title and buttons legible over scrolled content.
    func adoptContentScrollView(in content: UIView) {
        guard let scroll = content.firstDescendant(of: UIScrollView.self) else { return }
        setContentScrollView(scroll, for: .top)
        setContentScrollView(scroll, for: .bottom)
    }

    /// The controller on top of everything this one presents, for presenting over it.
    var topmostPresented: UIViewController {
        presentedViewController?.topmostPresented ?? self
    }
}
