import DesignSystem
import PkgFeature
import UIKit

/// The signed-in tabs, the catalog and its updates, with the member's account a sheet away from
/// their avatar.
final class SignedInViewController: UITabBarController {
    private let scope: SignedInScope
    private let session: ServerSession
    private let dependencies: RootViewController.Dependencies
    private let installers: Installers
    private let catalog: UINavigationController
    private let updates: UINavigationController

    init(
        scope: SignedInScope,
        session: ServerSession,
        dependencies: RootViewController.Dependencies
    ) {
        self.scope = scope
        self.session = session
        self.dependencies = dependencies
        installers = Installers(scope: scope)
        catalog = Theme.navigationController(
            CatalogViewController(scope: scope, installers: installers)
        )
        updates = Theme.navigationController(
            UpdatesViewController(scope: scope, installers: installers)
        )
        super.init(nibName: nil, bundle: nil)
        for navigation in [catalog, updates] {
            navigation.topViewController?.navigationItem.rightBarButtonItem =
                Theme.accountButton(profile: scope.profile) { [weak self] in
                    self?.showAccount()
                }
        }
        let catalog = catalog
        let updates = updates
        tabs = [
            UITab(
                title: "Apps",
                image: UIImage(systemName: "square.stack.3d.up.fill"),
                identifier: "apps"
            ) { _ in catalog },
            UITab(
                title: "Updates",
                image: UIImage(systemName: "arrow.down.circle.fill"),
                identifier: "updates"
            ) { _ in updates },
        ]
        mode = .tabSidebar
        let notifications = scope.notifications
        Task { await notifications.activate() }
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) {
        fatalError("init(coder:) is not supported")
    }

    override func viewDidLoad() {
        super.viewDidLoad()
        view.accessibilityIdentifier = "root.signedIn"
        view.backgroundColor = Palette.background
        tabBar.tintColor = Palette.tint
        scope.profile.activate()
    }

    override func updateProperties() {
        super.updateProperties()
        let count =
            scope.catalog.status == .loaded
            ? (scope.localObservations?.accessibleApps
                ?? (scope.catalog.hasMore ? [] : scope.catalog.apps)).count { app in
                    app.current.map { current in
                        current.installability(onOS: scope.osVersion, at: .now) == .installable
                            && scope.localObservations?.state(for: app)
                                .updateAvailability(for: current) == .update
                    } ?? false
                } : 0
        tab(forIdentifier: "updates")?.badgeValue = count > 0 ? "\(count)" : nil
    }

    /// Shows one app's current availability on the Apps tab.
    func showApp(_ appID: String) {
        presentedViewController?.dismiss(animated: false)
        selectedTab = tab(forIdentifier: "apps")
        catalog.popToRootViewController(animated: false)
        catalog.pushViewController(
            AppDetailViewController(model: scope.appDetail(appID), scope: scope),
            animated: true
        )
    }

    private func showAccount() {
        let account = AccountSheet(
            rootViewController: AccountViewController(
                scope: scope,
                session: session,
                dependencies: dependencies
            )
        )
        Theme.style(account.navigationBar)
        account.view.backgroundColor = Palette.background
        account.modalPresentationStyle = .formSheet
        account.sheetPresentationController?.prefersGrabberVisible = true
        present(account, animated: true)
    }
}

/// The account sheet's navigation. The root dismisses it when the signed-in screen goes away.
final class AccountSheet: UINavigationController {}
