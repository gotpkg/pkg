import UIKit

#if PKG_APP_UPDATES
import PkgAppUpdates
#endif

/// A disposable app for device evidence: it keeps a saved note across updates and, built as
/// `UpdatesSample`, offers its own updates through PkgAppUpdates. `PlainSample` is the same app
/// without the SDK.
@main
final class AppDelegate: UIResponder, UIApplicationDelegate {}

final class SceneDelegate: UIResponder, UIWindowSceneDelegate {
    var window: UIWindow?

    func scene(
        _ scene: UIScene,
        willConnectTo session: UISceneSession,
        options connectionOptions: UIScene.ConnectionOptions
    ) {
        guard let scene = scene as? UIWindowScene else { return }
        let window = UIWindow(windowScene: scene)
        window.rootViewController = SampleViewController()
        window.makeKeyAndVisible()
        self.window = window
    }
}

/// The saved note, the running build, and (with the SDK) the update state and actions.
final class SampleViewController: UIViewController {
    private static let noteKey = "sample.note"
    private let note = UITextField()
    private let build = UILabel()
    private let updates = UILabel()
    #if PKG_APP_UPDATES
    private let controller: UpdateController? = {
        guard
            let group = Bundle.main.object(forInfoDictionaryKey: "PkgUpdatesKeychainGroup")
                as? String,
            let configuration = try? UpdateConfiguration(keychainAccessGroup: group)
        else { return nil }
        return UpdateController(configuration: configuration)
    }()
    private var observation: UpdateObservation?
    #endif

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = .systemBackground
        note.borderStyle = .roundedRect
        note.placeholder = "A note that should survive updates"
        note.text = UserDefaults.standard.string(forKey: Self.noteKey)
        note.accessibilityIdentifier = "sample.note"
        note.addAction(
            UIAction { [weak note] _ in
                UserDefaults.standard.set(note?.text, forKey: Self.noteKey)
            },
            for: .editingChanged
        )
        let info = Bundle.main.infoDictionary ?? [:]
        build.text =
            "Version \(info["CFBundleShortVersionString"] as? String ?? "?") (\(info["CFBundleVersion"] as? String ?? "?"))"
        updates.numberOfLines = 0
        let stack = UIStackView(arrangedSubviews: [build, note, updates])
        stack.axis = .vertical
        stack.spacing = 12
        #if PKG_APP_UPDATES
        if let controller {
            for action in [UpdateAction.checkForUpdates, .installUpdate, .openPkg] {
                stack.addArrangedSubview(
                    UIButton(primaryAction: controller.makeAction(for: action, title: "\(action)"))
                )
            }
            observation = controller.observe { [weak self] controller in
                self?.updates.text = "\(controller.status)"
            }
        } else {
            updates.text = "This build has no signing team, so it cannot check for updates."
        }
        #else
        updates.text = "This sample updates only through pkg."
        #endif
        view.addSubview(stack)
        stack.translatesAutoresizingMaskIntoConstraints = false
        NSLayoutConstraint.activate([
            stack.topAnchor.constraint(equalTo: view.safeAreaLayoutGuide.topAnchor, constant: 20),
            stack.leadingAnchor.constraint(
                equalTo: view.safeAreaLayoutGuide.leadingAnchor,
                constant: 20
            ),
            stack.trailingAnchor.constraint(
                equalTo: view.safeAreaLayoutGuide.trailingAnchor,
                constant: -20
            ),
        ])
    }
}
