import DesignSystem
import Layout
import PkgContent
import PkgDomain
import PkgFeature
import SwiftUI
import UIKit

/// One build from the history: its facts, the install action, and where its request stands.
final class ReleaseViewController: UIViewController {
    private let model: AppDetailModel
    private let artifact: Artifact
    private let scope: SignedInScope

    init(model: AppDetailModel, artifact: Artifact, scope: SignedInScope) {
        self.model = model
        self.artifact = artifact
        self.scope = scope
        super.init(nibName: nil, bundle: nil)
        navigationItem.largeTitleDisplayMode = .never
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
        let model = model
        let artifact = artifact
        let content = UIHostingController(
            rootView: BuildContent(
                model: model,
                artifact: artifact,
                artworks: scope.artwork,
                scrolled: { [weak self] in
                    guard let self else { return }
                    Theme.setScrolled($0, on: navigationItem)
                },
                install: { Task { await model.install(artifact) } }
            )
        )
        content.view.backgroundColor = .clear
        addChild(content)
        view.addSubview(content.view)
        content.view.fill(self)
        content.didMove(toParent: self)
    }
}
