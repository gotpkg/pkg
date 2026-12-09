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
    private lazy var signInButton = Controls.primaryButton("Sign In", identifier: "signIn.button") {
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
        view.backgroundColor = Palette.background
        view.accessibilityIdentifier = "root.signIn"
        let session = session
        let server = UIStackView(axis: .vertical, spacing: Spacing.tight) {
            UILabel().configure {
                $0.text = "SIGN IN TO"
                $0.font = Typography.eyebrow(13)
                $0.adjustsFontForContentSizeCategory = true
                $0.textColor = Palette.secondaryLabel
            }
            Controls.displayLabel(34, identifier: "signIn.server").configure {
                $0.text = connection.origin.host
                $0.numberOfLines = 1
                $0.adjustsFontSizeToFitWidth = true
                $0.minimumScaleFactor = 0.55
            }
            Controls.label(.subheadline, color: Palette.secondaryLabel, identifier: "signIn.origin")
                .configure { $0.text = connection.origin.description }
        }.configure {
            $0.backgroundColor = Palette.surface
            $0.layer.cornerRadius = 24
            $0.layer.cornerCurve = .continuous
            $0.isLayoutMarginsRelativeArrangement = true
            $0.directionalLayoutMargins = NSDirectionalEdgeInsets(
                top: 20,
                leading: 20,
                bottom: 22,
                trailing: 20
            )
        }
        let stack = UIStackView(axis: .vertical, spacing: Spacing.relaxed) {
            UIStackView(axis: .vertical, alignment: .leading, spacing: 0) {
                Controls.wordmark(height: 58)
            }
            server
            Controls.label(.subheadline, color: Palette.secondaryLabel).configure {
                $0.text =
                    "You sign in on the server's own page with a passkey, an emailed sign-in link, or your password and authenticator code."
            }
            spinner
        }
        stack.setCustomSpacing(28, after: stack.arrangedSubviews[0])
        let actions = UIStackView(axis: .vertical, spacing: Spacing.standard) {
            signInButton
            Controls.plainButton("Use a Different Server", identifier: "signIn.forget") {
                Task { await session.forgetServer() }
            }
        }
        Controls.scrollingStack(in: self, stack: stack, footer: actions)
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
