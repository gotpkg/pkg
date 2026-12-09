import Configurable
import DesignSystem
import Layout
import StoreDomain
import StoreFeature
import UIKit

/// The chosen store, signed out: sign in, or choose another store.
final class SignInViewController: UIViewController {
    private let session: StoreSession
    private let connection: StoreConnection
    private let spinner = UIActivityIndicatorView(style: .medium).configure {
        $0.accessibilityIdentifier = "signIn.progress"
    }
    private lazy var signInButton = Controls.button("Sign In", identifier: "signIn.button") {
        [session] in session.signIn()
    }

    init(session: StoreSession, connection: StoreConnection) {
        self.session = session
        self.connection = connection
        super.init(nibName: nil, bundle: nil)
        title = "Sign In"
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) {
        fatalError("init(coder:) is not supported")
    }

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = .systemBackground
        view.accessibilityIdentifier = "root.signIn"
        let session = session
        let stack = UIStackView(axis: .vertical, spacing: Spacing.relaxed) {
            Controls.label(.largeTitle, identifier: "signIn.store").configure {
                $0.text = connection.origin.host
            }
            Controls.label(.body, color: .secondaryLabel, identifier: "signIn.origin").configure {
                $0.text = connection.origin.description
            }
            Controls.label(.footnote, color: .secondaryLabel).configure {
                $0.text =
                    "You sign in on the store's own page with a passkey, an emailed sign-in link, or your password and authenticator code."
            }
            signInButton
            spinner
            Controls.button(
                "Use a Different Store",
                style: .borderless(),
                identifier: "signIn.forget"
            ) { Task { await session.forgetStore() } }
        }
        Controls.scrollingStack(in: self, stack: stack)
    }

    override func updateProperties() {
        super.updateProperties()
        if case .signingIn = session.state {
            spinner.startAnimating()
            signInButton.isEnabled = false
        } else {
            spinner.stopAnimating()
            signInButton.isEnabled = true
        }
    }
}
