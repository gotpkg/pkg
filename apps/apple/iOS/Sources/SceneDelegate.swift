import PkgUIKit
import UIKit

/// pkg's one window. URLs opened with the `pkg-server` scheme reach the session from here.
final class SceneDelegate: UIResponder, UIWindowSceneDelegate {
    var window: UIWindow?
    private(set) var root: RootViewController?

    private var composition: Composition? {
        (UIApplication.shared.delegate as? AppDelegate)?.composition
    }

    func scene(
        _ scene: UIScene,
        willConnectTo session: UISceneSession,
        options connectionOptions: UIScene.ConnectionOptions
    ) {
        guard let scene = scene as? UIWindowScene, let composition else { return }
        let root = composition.makeRootViewController()
        let window = UIWindow(windowScene: scene)
        window.rootViewController = root
        window.makeKeyAndVisible()
        self.window = window
        self.root = root
        open(connectionOptions.urlContexts)
    }

    func scene(_ scene: UIScene, openURLContexts contexts: Set<UIOpenURLContext>) {
        open(contexts)
    }

    func sceneDidBecomeActive(_ scene: UIScene) {
        composition?.session.renewSharedItem()
        root?.refreshLocalState()
    }

    private func open(_ contexts: Set<UIOpenURLContext>) {
        guard let session = composition?.session else { return }
        for context in contexts {
            let url = context.url
            Task { await session.handle(url) }
        }
    }
}
