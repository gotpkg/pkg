import Configurable
import DesignSystem
import Layout
import PkgDomain
import PkgFeature
import UIKit

/// The chosen server, signed out: sign in, or choose another server.
final class SignInViewController: UIViewController {
    private let session: ServerSession
    private let connection: ServerConnection
    private let spinner = UIActivityIndicatorView(style: .medium).configure {
        $0.accessibilityIdentifier = "signIn.progress"
    }
    private lazy var signInButton = Controls.button("Sign In", identifier: "signIn.button") {
        [session] in session.signIn()
    }

    init(session: ServerSession, connection: ServerConnection) {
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
            Controls.label(.largeTitle, identifier: "signIn.server").configure {
                $0.text = connection.origin.host
            }
            Controls.label(.body, color: .secondaryLabel, identifier: "signIn.origin").configure {
                $0.text = connection.origin.description
            }
            Controls.label(.footnote, color: .secondaryLabel).configure {
                $0.text =
                    "You sign in on the server's own page with a passkey, an emailed sign-in link, or your password and authenticator code."
            }
            signInButton
            spinner
            Controls.button(
                "Use a Different Server",
                style: .borderless(),
                identifier: "signIn.forget"
            ) { Task { await session.forgetServer() } }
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
