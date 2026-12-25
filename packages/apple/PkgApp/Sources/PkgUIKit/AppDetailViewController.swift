import DesignSystem
import Layout
import PkgContent
import PkgDomain
import PkgFeature
import SwiftUI
import UIKit

/// One app's page. Once its header scrolls away, the navigation bar carries the app's icon and
/// its action, as an App Store page does.
final class AppDetailViewController: UIViewController {
    private let model: AppDetailModel
    private let scope: SignedInScope
    private var content: UIHostingController<AppDetailContent>?
    private lazy var compactIcon = UIHostingController(
        rootView: DetailNavigationIcon(model: model, artworks: scope.artwork)
    )
    private lazy var compactAction = UIHostingController(
        rootView: DetailNavigationAction(model: model) { [weak self] in self?.install() }
    )

    init(model: AppDetailModel, scope: SignedInScope) {
        self.model = model
        self.scope = scope
        super.init(nibName: nil, bundle: nil)
        navigationItem.largeTitleDisplayMode = .never
        navigationItem.backButtonDisplayMode = .minimal
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) {
        fatalError("init(coder:) is not supported")
    }

    override func viewDidLayoutSubviews() {
        super.viewDidLayoutSubviews()
        if contentScrollView(for: .top) == nil { adoptContentScrollView(in: view) }
    }

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = Palette.background
        let content = UIHostingController(
            rootView: AppDetailContent(
                model: model,
                artworks: scope.artwork,
                callbacks: AppDetailContent.Callbacks(
                    install: { [weak self] in self?.install() },
                    showHistory: { [weak self] in self?.showHistory() },
                    openApp: { [weak self] in self?.openApp() },
                    scrolled: { [weak self] in
                        guard let self else { return }
                        Theme.setScrolled($0, on: navigationItem)
                    },
                    iconCovered: { [weak self] in self?.showCompactIcon($0) },
                    actionCovered: { [weak self] in self?.showCompactAction($0) }
                )
            )
        )
        content.view.backgroundColor = .clear
        addChild(content)
        view.addSubview(content.view)
        content.view.fill(self)
        content.didMove(toParent: self)
        self.content = content
        for host in [compactIcon, compactAction] as [UIViewController] {
            host.view.backgroundColor = .clear
        }
        compactIcon.sizingOptions = .intrinsicContentSize
        compactAction.sizingOptions = .intrinsicContentSize
    }

    override func viewDidAppear(_ animated: Bool) {
        super.viewDidAppear(animated)
        model.activate()
    }

    override func viewDidDisappear(_ animated: Bool) {
        super.viewDidDisappear(animated)
        model.deactivate()
    }

    override func updateProperties() {
        super.updateProperties()
        navigationItem.backButtonTitle = model.app?.name
    }

    private func showCompactIcon(_ shown: Bool) {
        UIView.animate(withDuration: 0.2) { [self] in
            navigationItem.titleView = shown ? compactIcon.view : nil
        }
    }

    private func showCompactAction(_ shown: Bool) {
        UIView.animate(withDuration: 0.2) { [self] in
            navigationItem.rightBarButtonItem =
                shown ? UIBarButtonItem(customView: compactAction.view) : nil
            navigationItem.rightBarButtonItem?.hidesSharedBackground = true
        }
    }

    private func install() {
        guard let current = model.app?.current else { return }
        let model = model
        Task { await model.install(current) }
    }

    private func openApp() {
        let model = model
        Task { [weak self] in
            guard !(await model.openApp()), let self else { return }
            let alert = Controls.alert(
                title: "Couldn't Open App",
                message: "This iPhone couldn't open the app. Refresh its status and try again."
            ) {}
            self.present(alert, animated: true)
        }
    }

    private func showHistory() {
        navigationController?.pushViewController(
            ReleaseHistoryViewController(model: model, scope: scope),
            animated: true
        )
    }
}

/// The app's icon in the navigation bar.
struct DetailNavigationIcon: View {
    let model: AppDetailModel
    let artworks: ArtworkStore

    var body: some View {
        AppIcon(model.artwork ?? artworks.artwork[model.appID], side: 30)
    }
}

/// The app's action in the navigation bar.
struct DetailNavigationAction: View {
    let model: AppDetailModel
    let install: () -> Void

    var body: some View {
        if let app = model.app {
            let installability =
                model.currentReleaseKnown
                ? app.current.map(model.installability(of:)) : nil
            let action = AppAction(
                app: app,
                localState: model.localState,
                installability: installability,
                handoff: model.handoff
            )
            if action != .unavailable {
                ActionCapsule(action, perform: install)
            }
        }
    }
}
