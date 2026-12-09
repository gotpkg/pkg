import Configurable
import DesignSystem
import Layout
import PkgContent
import PkgDomain
import PkgFeature
import UIKit

/// Choosing a server: the address, then the server's host and exact origin to confirm before pkg
/// signs in. Modally, for a link or a switch, it also names the server it would replace.
final class ConnectViewController: UIViewController {
    private let model: ConnectModel
    private let isModal: Bool
    private let addressField = UITextField().configure {
        $0.placeholder = "pkg.example.com"
        $0.keyboardType = .URL
        $0.textContentType = .URL
        $0.autocapitalizationType = .none
        $0.autocorrectionType = .no
        $0.returnKeyType = .go
        $0.clearButtonMode = .whileEditing
        $0.font = .preferredFont(forTextStyle: .body)
        $0.adjustsFontForContentSizeCategory = true
        $0.textColor = Palette.label
        $0.backgroundColor = Palette.surface
        $0.layer.cornerRadius = 16
        $0.layer.cornerCurve = .continuous
        $0.layer.borderColor = Palette.separator.cgColor
        $0.layer.borderWidth = 1
        let globe = UIImageView(image: UIImage(systemName: "globe")).configure {
            $0.tintColor = Palette.secondaryLabel
            $0.contentMode = .center
            $0.frame = CGRect(x: 14, y: 0, width: 22, height: 24)
        }
        let padding = UIView(frame: CGRect(x: 0, y: 0, width: 46, height: 24))
        padding.addSubview(globe)
        $0.leftView = padding
        $0.leftViewMode = .always
        $0.accessibilityIdentifier = "connect.address"
    }
    private let statusLabel = Controls.label(
        .footnote,
        color: Palette.secondaryLabel,
        identifier: "connect.status"
    )
    private let spinner = UIActivityIndicatorView(style: .medium)
    private let serverHost = UILabel().configure {
        $0.font = Typography.heading(26, relativeTo: .title2)
        $0.adjustsFontForContentSizeCategory = true
        $0.textColor = Palette.label
        $0.numberOfLines = 1
        $0.adjustsFontSizeToFitWidth = true
        $0.minimumScaleFactor = 0.55
        $0.accessibilityIdentifier = "connect.serverHost"
    }
    private let serverOrigin = Controls.label(
        .subheadline,
        color: Palette.secondaryLabel,
        identifier: "connect.serverOrigin"
    )
    private let replacingLabel = Controls.label(
        .footnote,
        color: Palette.warning,
        identifier: "connect.replacing"
    )
    private let trustCard = UIStackView(axis: .vertical, spacing: Spacing.standard) {}
    /// The confirming button, shown with the trust card once the server answers.
    private let confirmHolder = UIStackView(axis: .vertical, spacing: 0) {}
    private lazy var checkButton = Controls.primaryButton(
        "Continue",
        identifier: "connect.continue"
    ) {
        [model] in model.check()
    }
    private lazy var confirmButton = Controls.primaryButton(
        "Connect and Sign In",
        identifier: "connect.confirm"
    ) {
        [weak self] in self?.confirm()
    }

    init(model: ConnectModel, isModal: Bool) {
        self.model = model
        self.isModal = isModal
        super.init(nibName: nil, bundle: nil)
        title = "Connect to a Server"
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) {
        fatalError("init(coder:) is not supported")
    }

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = Palette.background
        view.accessibilityIdentifier = "root.connect"
        if isModal {
            navigationItem.rightBarButtonItem = UIBarButtonItem(
                systemItem: .close,
                primaryAction: UIAction { [weak self] _ in self?.cancel() }
            )
            navigationItem.rightBarButtonItem?.accessibilityIdentifier = "connect.cancel"
        }
        let model = model
        addressField.addAction(
            UIAction { [weak addressField] _ in model.edit(addressField?.text ?? "") },
            for: .editingChanged
        )
        addressField.addAction(UIAction { _ in model.check() }, for: .primaryActionTriggered)
        addressField.frame(height: 56)
        trustCard.configure {
            $0.backgroundColor = Palette.surface
            $0.layer.cornerRadius = 24
            $0.layer.cornerCurve = .continuous
            $0.isLayoutMarginsRelativeArrangement = true
            $0.directionalLayoutMargins = NSDirectionalEdgeInsets(
                top: 20,
                leading: 20,
                bottom: 20,
                trailing: 20
            )
        }
        trustCard.addArrangedSubviews {
            UIStackView(axis: .horizontal, alignment: .center, spacing: Spacing.standard) {
                UIImageView(image: UIImage(systemName: "checkmark.shield.fill")).configure {
                    $0.tintColor = Palette.tint
                    $0.setContentHuggingPriority(.required, for: .horizontal)
                }
                UILabel().configure {
                    $0.text = "PKG WILL TRUST THIS SERVER"
                    $0.font = Typography.eyebrow(13)
                    $0.adjustsFontForContentSizeCategory = true
                    $0.textColor = Palette.secondaryLabel
                }
            }
            serverHost
            serverOrigin
            replacingLabel
            Controls.label(.footnote, color: Palette.secondaryLabel).configure {
                $0.text =
                    "You'll sign in on the server's own page; pkg keeps the sign-in on this iPhone."
            }
        }
        trustCard.setCustomSpacing(4, after: serverHost)
        trustCard.setCustomSpacing(16, after: serverOrigin)
        confirmHolder.addArrangedSubview(confirmButton)
        let stack = UIStackView(axis: .vertical, spacing: Spacing.relaxed) {
            header()
            addressField
            UIStackView(axis: .horizontal, spacing: Spacing.standard) {
                spinner
                statusLabel
            }
            trustCard
        }
        let actions = UIStackView(axis: .vertical, spacing: 0) {
            checkButton
            confirmHolder
        }
        Controls.scrollingStack(in: self, stack: stack, footer: actions)
    }

    private func header() -> UIView {
        let intro = Controls.label(.body, color: Palette.secondaryLabel).configure {
            $0.text =
                "Enter your server's address, or open the connection link from the server's website."
        }
        guard !isModal else { return intro }
        let headline = Controls.displayLabel(38).configure {
            $0.text = "Connect to your pkg server"
        }
        return UIStackView(axis: .vertical, alignment: .leading, spacing: 14) {
            Controls.wordmark(height: 58)
            headline
            intro
        }.configure { $0.setCustomSpacing(26, after: $0.arrangedSubviews[0]) }
    }

    override func updateProperties() {
        super.updateProperties()
        if addressField.text != model.address, !addressField.isEditing {
            addressField.text = model.address
        }
        trustCard.isHidden = true
        confirmHolder.isHidden = true
        checkButton.isHidden = false
        checkButton.isEnabled = !model.address.trimmingCharacters(in: .whitespaces).isEmpty
        spinner.stopAnimating()
        statusLabel.text = nil
        statusLabel.textColor = Palette.secondaryLabel
        switch model.status {
        case .editing:
            break
        case .checking(let origin):
            spinner.startAnimating()
            statusLabel.text = "Asking \(origin.host)…"
        case .ready(let discovery):
            trustCard.isHidden = false
            confirmHolder.isHidden = false
            checkButton.isHidden = true
            serverHost.text = discovery.origin.host
            serverOrigin.text = discovery.origin.description
            replacingLabel.text = model.replacing.map {
                "This signs you out of \($0.origin.host) on this iPhone."
            }
            replacingLabel.isHidden = model.replacing == nil
        case .failed(let failure):
            statusLabel.text = PkgCopy.connect(failure)
            statusLabel.textColor = Palette.danger
        }
    }

    private func confirm() {
        let model = model
        confirmButton.isEnabled = false
        Task { [weak self] in
            // Sign-in presents its browser over pkg's window, which it can't do while this sheet
            // is still leaving; it would then wait forever for a callback.
            if let self, isModal {
                await withCheckedContinuation { gone in dismiss(animated: true) { gone.resume() } }
            }
            await model.confirm()
        }
    }

    private func cancel() {
        model.cancel()
        dismiss(animated: true)
    }
}
