import StoreFeature
import UIKit

/// The signed-in tabs: the catalog, the member's installations, and their account.
final class SignedInViewController: UITabBarController {
    private let scope: SignedInScope
    private let dependencies: StoreRootViewController.Dependencies
    private let catalog: UINavigationController

    init(
        scope: SignedInScope,
        session: StoreSession,
        dependencies: StoreRootViewController.Dependencies
    ) {
        self.scope = scope
        self.dependencies = dependencies
        catalog = UINavigationController(
            rootViewController: CatalogViewController(scope: scope, dependencies: dependencies)
        )
        super.init(nibName: nil, bundle: nil)
        catalog.tabBarItem = UITabBarItem(
            title: "Apps",
            image: UIImage(systemName: "square.grid.2x2"),
            tag: 0
        )
        let installations = UINavigationController(
            rootViewController: InstallationsViewController(model: scope.installations)
        )
        installations.tabBarItem = UITabBarItem(
            title: "Installations",
            image: UIImage(systemName: "iphone"),
            tag: 1
        )
        let account = UINavigationController(
            rootViewController: AccountViewController(
                scope: scope,
                session: session,
                dependencies: dependencies
            )
        )
        account.tabBarItem = UITabBarItem(
            title: "Account",
            image: UIImage(systemName: "person.crop.circle"),
            tag: 2
        )
        viewControllers = [catalog, installations, account]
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
    }

    /// Shows one app's current availability on the Apps tab.
    func showApp(_ appID: String) {
        selectedViewController = catalog
        catalog.popToRootViewController(animated: false)
        catalog.pushViewController(
            AppDetailViewController(
                model: scope.appDetail(appID),
                scope: scope,
                dependencies: dependencies
            ),
            animated: true
        )
    }
}
