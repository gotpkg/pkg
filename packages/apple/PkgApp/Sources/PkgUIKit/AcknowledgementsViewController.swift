import Configurable
import DesignSystem
import Layout
import UIKit

/// pkg's license and the notices of the third-party software in this build, set from their
/// Markdown.
final class AcknowledgementsViewController: UIViewController {
    private let text: String

    init(text: String) {
        self.text = text
        super.init(nibName: nil, bundle: nil)
        title = "Acknowledgements"
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) {
        fatalError("init(coder:) is not supported")
    }

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = Palette.background
        // A text view rather than a label: it lays out only the visible part of the long text.
        let textView = UITextView().configure {
            $0.isEditable = false
            $0.backgroundColor = .clear
            $0.linkTextAttributes = [.foregroundColor: Palette.tint]
            $0.textContainerInset = UIEdgeInsets(
                top: Spacing.relaxed,
                left: Spacing.relaxed,
                bottom: Spacing.relaxed,
                right: Spacing.relaxed
            )
            $0.accessibilityIdentifier = "acknowledgements.text"
        }
        view.addSubview(textView)
        let spinner = UIActivityIndicatorView(style: .medium).configure { $0.startAnimating() }
        view.addSubview(spinner)
        spinner.layout {
            $0.centerXAnchor == view.centerXAnchor
            $0.centerYAnchor == view.centerYAnchor
        }
        // The notices run to thousands of lines, so they are set off the main thread.
        let text = text
        Task { [weak textView, weak spinner] in
            let rendered = await Task.detached(priority: .userInitiated) {
                Rendered(text: MarkdownText.attributed(text))
            }.value
            textView?.attributedText = rendered.text
            spinner?.removeFromSuperview()
        }
        textView.layout {
            $0.topAnchor == view.topAnchor
            $0.bottomAnchor == view.bottomAnchor
            $0.leadingAnchor == view.safeAreaLayoutGuide.leadingAnchor
            $0.trailingAnchor == view.safeAreaLayoutGuide.trailingAnchor
        }
    }
}

/// An attributed string made off the main thread and handed to it once, never shared.
private struct Rendered: @unchecked Sendable {
    let text: NSAttributedString
}
