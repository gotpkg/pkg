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
        $0.borderStyle = .roundedRect
        $0.keyboardType = .URL
        $0.textContentType = .URL
        $0.autocapitalizationType = .none
        $0.autocorrectionType = .no
        $0.returnKeyType = .go
        $0.accessibilityIdentifier = "connect.address"
    }
    private let statusLabel = Controls.label(
        .footnote,
        color: .secondaryLabel,
        identifier: "connect.status"
    )
    private let spinner = UIActivityIndicatorView(style: .medium)
    private let serverHost = Controls.label(.title2, identifier: "connect.serverHost")
    private let serverOrigin = Controls.label(
        .body,
        color: .secondaryLabel,
        identifier: "connect.serverOrigin"
    )
    private let replacingLabel = Controls.label(
        .footnote,
        color: .secondaryLabel,
        identifier: "connect.replacing"
    )
    private let trustCard = UIStackView(axis: .vertical, spacing: Spacing.standard) {}
    private lazy var checkButton = Controls.button("Continue", identifier: "connect.continue") {
        [model] in model.check()
    }
    private lazy var confirmButton = Controls.button(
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
        view.backgroundColor = .systemBackground
        view.accessibilityIdentifier = "root.connect"
        if isModal {
            navigationItem.leftBarButtonItem = UIBarButtonItem(
                systemItem: .cancel,
                primaryAction: UIAction { [weak self] _ in self?.cancel() }
            )
            navigationItem.leftBarButtonItem?.accessibilityIdentifier = "connect.cancel"
        }
        let model = model
        addressField.addAction(
            UIAction { [weak addressField] _ in model.edit(addressField?.text ?? "") },
            for: .editingChanged
        )
        addressField.addAction(UIAction { _ in model.check() }, for: .primaryActionTriggered)
        trustCard.addArrangedSubviews {
            Controls.label(.subheadline, color: .secondaryLabel).configure {
                $0.text = "pkg will sign in to this server and trust it with your sign-in:"
            }
            serverHost
            serverOrigin
            replacingLabel
            confirmButton
        }
        let intro = Controls.label(.body, color: .secondaryLabel).configure {
            $0.text =
                "Enter your server's address, or open the connection link from the server's website."
        }
        let stack = UIStackView(axis: .vertical, spacing: Spacing.relaxed) {
            intro
            addressField
            checkButton
            UIStackView(axis: .horizontal, spacing: Spacing.standard) {
                spinner
                statusLabel
            }
            trustCard
        }
        Controls.scrollingStack(in: self, stack: stack)
    }

    override func updateProperties() {
        super.updateProperties()
        if addressField.text != model.address, !addressField.isEditing {
            addressField.text = model.address
        }
        trustCard.isHidden = true
        spinner.stopAnimating()
        statusLabel.text = nil
        statusLabel.textColor = .secondaryLabel
        switch model.status {
        case .editing:
            break
        case .checking(let origin):
            spinner.startAnimating()
            statusLabel.text = "Asking \(origin.host)…"
        case .ready(let discovery):
            trustCard.isHidden = false
            serverHost.text = discovery.origin.host
            serverOrigin.text = discovery.origin.description
            replacingLabel.text = model.replacing.map {
                "This signs you out of \($0.origin.host) on this iPhone."
            }
            replacingLabel.isHidden = model.replacing == nil
        case .failed(let failure):
            statusLabel.text = PkgCopy.connect(failure)
            statusLabel.textColor = .systemRed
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
