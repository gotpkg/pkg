import Configurable
import DesignSystem
import Layout
import StoreContent
import StoreDomain
import StoreFeature
import SwiftUI
import UIKit

/// One app: what it is, its current build with the install action, what the store knows about
/// the member's copy, and the way to its build history.
final class AppDetailViewController: UIViewController {
    private let model: AppDetailModel
    private let scope: SignedInScope
    private let dependencies: StoreRootViewController.Dependencies
    private let artwork = UIImageView().configure {
        $0.contentMode = .scaleAspectFit
        $0.layer.cornerRadius = 14
        $0.clipsToBounds = true
        $0.tintColor = .secondaryLabel
    }
    private let nameLabel = Controls.label(.title2, identifier: "detail.name")
    private let descriptionLabel = Controls.label(.body, color: .secondaryLabel)
    private let caller = UIHostingController(rootView: AnyView(EmptyView()))
    private let statusLabel = Controls.label(
        .footnote,
        color: .secondaryLabel,
        identifier: "detail.status"
    )
    private let current: ReleaseViewController

    init(
        model: AppDetailModel,
        scope: SignedInScope,
        dependencies: StoreRootViewController.Dependencies
    ) {
        self.model = model
        self.scope = scope
        self.dependencies = dependencies
        current = ReleaseViewController(
            model: model,
            artifact: nil,
            origin: scope.connection.origin,
            openInSafari: dependencies.openInSafari
        )
        super.init(nibName: nil, bundle: nil)
        navigationItem.largeTitleDisplayMode = .never
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) {
        fatalError("init(coder:) is not supported")
    }

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = .systemBackground
        caller.sizingOptions = .intrinsicContentSize
        caller.view.backgroundColor = .clear
        addChild(caller)
        addChild(current)
        let stack = UIStackView(axis: .vertical, spacing: Spacing.relaxed) {
            UIStackView(axis: .horizontal, alignment: .center, spacing: Spacing.standard) {
                artwork.frame(64)
                nameLabel
            }
            descriptionLabel
            caller.view
            current.view
            statusLabel
            Controls.button("Build History", style: .gray(), identifier: "detail.history") {
                [weak self] in self?.showHistory()
            }
        }
        Controls.scrollingStack(in: self, stack: stack)
        caller.didMove(toParent: self)
        current.didMove(toParent: self)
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
        let app = model.app
        title = app?.name
        nameLabel.text = app?.name
        descriptionLabel.text = app?.description
        descriptionLabel.isHidden = app?.description == nil
        artwork.image =
            model.artwork.flatMap(UIImage.init(data:)) ?? UIImage(systemName: "app.dashed")
        caller.rootView = AnyView(app.map { CallerStateSummary(caller: $0.caller) })
        statusLabel.text =
            switch model.status {
            case .failed(let failure): StoreCopy.failure(failure)
            case .loaded where app?.current == nil: "The store offers no build of this app now."
            case .loading where app == nil: "Loading…"
            default: nil
            }
    }

    private func showHistory() {
        navigationController?.pushViewController(
            ReleaseHistoryViewController(
                model: model,
                origin: scope.connection.origin,
                openInSafari: dependencies.openInSafari
            ),
            animated: true
        )
    }
}
