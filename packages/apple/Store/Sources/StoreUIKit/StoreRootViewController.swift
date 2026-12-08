import Configurable
import StoreContent
import StoreDomain
import StoreFeature
import UIKit

/// pkg's window content: connecting, signing in, or the signed-in tabs, following the session.
///
/// It presents the session's notices and asks the person about connection links. While signed in
/// it owns that connection's ``SignedInScope``; leaving the connection releases it.
public final class StoreRootViewController: UIViewController {
    /// What the store screens need from the shell beyond the session.
    public struct Dependencies {
        public let discovery: any StoreDiscovering
        public let scopeServices: SignedInScope.Services
        /// pkg's own update through the in-app updates SDK, when this build can check.
        public let selfUpdate: (any SelfUpdating)?
        /// Opens iOS Settings at pkg's page, for notification permission.
        public let openSystemSettings: @MainActor () -> Void
        /// Opens a URL in Safari, such as the store's website when iOS cannot open an
        /// installation request here.
        public let openInSafari: @MainActor (URL) -> Void
        /// pkg's license and the notices of the third-party software in this build, which the
        /// Account tab's Acknowledgements screen shows.
        public let acknowledgements: @MainActor () -> String

        public init(
            discovery: any StoreDiscovering,
            scopeServices: SignedInScope.Services,
            selfUpdate: (any SelfUpdating)?,
            openSystemSettings: @escaping @MainActor () -> Void,
            openInSafari: @escaping @MainActor (URL) -> Void,
            acknowledgements: @escaping @MainActor () -> String
        ) {
            self.discovery = discovery
            self.scopeServices = scopeServices
            self.selfUpdate = selfUpdate
            self.openSystemSettings = openSystemSettings
            self.openInSafari = openInSafari
            self.acknowledgements = acknowledgements
        }
    }

    private enum Screen: Equatable {
        case connect
        case signIn(StoreOrigin)
        case signedIn(clientInstallationID: String)
    }

    private let session: StoreSession
    private let dependencies: Dependencies
    private var screen: Screen?
    private var content: UIViewController?
    private var effects: [Task<Void, Never>] = []
    /// The signed-in connection's models, while signed in.
    public private(set) var scope: SignedInScope?

    public init(session: StoreSession, dependencies: Dependencies) {
        self.session = session
        self.dependencies = dependencies
        super.init(nibName: nil, bundle: nil)
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) {
        fatalError("init(coder:) is not supported")
    }

    isolated deinit {
        for effect in effects { effect.cancel() }
    }

    override public func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = .systemBackground
        let session = session
        effects = [
            Task { [weak self] in
                for await notice in Observations({ session.notice }) {
                    self?.present(notice)
                }
            },
            Task { [weak self] in
                for await request in Observations({ session.linkRequest }) {
                    self?.present(request)
                }
            },
        ]
    }

    /// Swaps the content when the session moves to another screen. Signing in again with a new
    /// client installation is a new screen, so nothing from the last sign-in is reused.
    override public func updateProperties() {
        super.updateProperties()
        let next: Screen =
            switch session.state {
            case .notConnected: .connect
            case .signedOut(let connection), .signingIn(let connection): .signIn(connection.origin)
            case .signedIn(let connection):
                .signedIn(clientInstallationID: connection.clientInstallationID)
            }
        guard next != screen else { return }
        screen = next
        show(makeContent())
    }

    /// Shows the app a notification refers to, when it belongs to the signed-in store.
    public func open(_ reference: NotificationReference) {
        guard let appID = session.appID(for: reference) else { return }
        (content as? SignedInViewController)?.showApp(appID)
    }

    private func makeContent() -> UIViewController {
        scope = nil
        switch session.state {
        case .notConnected:
            return ConnectViewController(
                model: ConnectModel(session: session, discovery: dependencies.discovery),
                isModal: false
            )
        case .signedOut(let connection), .signingIn(let connection):
            return SignInViewController(session: session, connection: connection)
        case .signedIn(let connection):
            guard let api = session.api else { return UIViewController() }
            let scope = SignedInScope(
                session: session,
                connection: connection,
                api: api,
                services: dependencies.scopeServices
            )
            self.scope = scope
            return SignedInViewController(
                scope: scope,
                session: session,
                dependencies: dependencies
            )
        }
    }

    private func show(_ next: UIViewController) {
        if let content {
            content.willMove(toParent: nil)
            content.view.removeFromSuperview()
            content.removeFromParent()
        }
        addChild(next)
        view.addSubview(next.view)
        next.view.pin(to: view)
        next.didMove(toParent: self)
        content = next
    }

    private func present(_ notice: SessionNotice?) {
        guard let notice else { return }
        let text = StoreCopy.notice(notice)
        let session = session
        let alert = Controls.alert(title: text.title, message: text.message) {
            session.dismissNotice()
        }
        alert.view.accessibilityIdentifier = "root.notice"
        topmostPresented.present(alert, animated: true)
    }

    private func present(_ request: StoreSession.LinkRequest?) {
        guard let request else { return }
        let origin =
            switch request {
            case .connect(let origin), .switchStore(let origin): origin
            }
        let connect = ConnectViewController(
            model: ConnectModel(
                session: session,
                discovery: dependencies.discovery,
                origin: origin
            ),
            isModal: true
        )
        topmostPresented.present(
            UINavigationController(rootViewController: connect),
            animated: true
        )
    }
}
