import Configurable
import DesignSystem
import Layout
import UIKit

/// pkg's license and the notices of the third-party software in this build, as plain text.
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
            $0.text = text
            $0.isEditable = false
            $0.font = .preferredFont(forTextStyle: .footnote)
            $0.adjustsFontForContentSizeCategory = true
            $0.textColor = Palette.label
            $0.backgroundColor = .clear
            $0.textContainerInset = UIEdgeInsets(
                top: Spacing.relaxed,
                left: Spacing.relaxed,
                bottom: Spacing.relaxed,
                right: Spacing.relaxed
            )
            $0.accessibilityIdentifier = "acknowledgements.text"
        }
        view.addSubview(textView)
        textView.layout {
            $0.topAnchor == view.topAnchor
            $0.bottomAnchor == view.bottomAnchor
            $0.leadingAnchor == view.safeAreaLayoutGuide.leadingAnchor
            $0.trailingAnchor == view.safeAreaLayoutGuide.trailingAnchor
        }
    }
}
