import DesignSystem
import Layout
import PkgContent
import PkgDomain
import PkgFeature
import SwiftUI
import UIKit

/// Every retained build of an app, newest first.
final class ReleaseHistoryViewController: UIViewController {
    private let model: AppDetailModel
    private let scope: SignedInScope

    init(model: AppDetailModel, scope: SignedInScope) {
        self.model = model
        self.scope = scope
        super.init(nibName: nil, bundle: nil)
        title = "Build History"
        navigationItem.largeTitleDisplayMode = .always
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
            rootView: BuildHistoryContent(
                model: model,
                artworks: scope.artwork,
                scrolled: { [weak self] in
                    guard let self else { return }
                    Theme.setScrolled($0, on: navigationItem)
                },
                open: { [weak self] artifact in self?.show(artifact) },
                install: { [model] artifact in Task { await model.install(artifact) } }
            )
        )
        content.view.backgroundColor = .clear
        addChild(content)
        view.addSubview(content.view)
        content.view.fill(self)
        content.didMove(toParent: self)
        view.accessibilityIdentifier = "history.list"
    }

    override func viewDidAppear(_ animated: Bool) {
        super.viewDidAppear(animated)
        if model.historyStatus != .loaded { model.loadHistory() }
    }

    private func show(_ artifact: Artifact) {
        navigationController?.pushViewController(
            ReleaseViewController(model: model, artifact: artifact, scope: scope),
            animated: true
        )
    }
}
