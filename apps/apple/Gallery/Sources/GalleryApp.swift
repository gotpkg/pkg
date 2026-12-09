import UIKit

/// pkg's real screens over in-memory services and fixture apps, for design review in Simulator.
/// Launch with `-galleryScenario connect`, `signIn` or `link` for those screens; the default is a
/// signed-in member of a server with a few apps.
@main
final class AppDelegate: UIResponder, UIApplicationDelegate {}

final class SceneDelegate: UIResponder, UIWindowSceneDelegate {
    var window: UIWindow?
    private var gallery: Gallery?

    func scene(
        _ scene: UIScene,
        willConnectTo session: UISceneSession,
        options connectionOptions: UIScene.ConnectionOptions
    ) {
        guard let scene = scene as? UIWindowScene else { return }
        let scenario =
            UserDefaults.standard.string(forKey: "galleryScenario")
            .flatMap(Gallery.Scenario.init(rawValue:)) ?? .signedIn
        let gallery = Gallery(scenario: scenario)
        let window = UIWindow(windowScene: scene)
        window.rootViewController = gallery.root
        window.makeKeyAndVisible()
        self.window = window
        self.gallery = gallery
        gallery.start()
    }
}
