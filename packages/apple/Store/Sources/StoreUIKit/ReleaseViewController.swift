import Configurable
import DesignSystem
import Layout
import StoreContent
import StoreDomain
import StoreFeature
import SwiftUI
import UIKit

/// One build: its facts, the install action, and where its installation request stands. With no
/// build given it shows the app's current build.
final class ReleaseViewController: UIViewController {
    private let model: AppDetailModel
    private let fixedArtifact: Artifact?
    private let openInSafari: @MainActor (URL) -> Void
    private let origin: StoreOrigin
    private let summary = UIHostingController(rootView: AnyView(EmptyView()))
    private let handoffLabel = Controls.label(.footnote, identifier: "release.handoff")
    private lazy var installButton = Controls.button("Install", identifier: "release.install") {
        [weak self] in self?.install()
    }
    private lazy var websiteButton = Controls.button(
        "Open the Store's Website",
        style: .borderless(),
        identifier: "release.website"
    ) { [openInSafari, origin] in openInSafari(origin.url) }
    private let stack = UIStackView(axis: .vertical, spacing: Spacing.standard) {}

    init(
        model: AppDetailModel,
        artifact: Artifact?,
        origin: StoreOrigin,
        openInSafari: @escaping @MainActor (URL) -> Void
    ) {
        self.model = model
        fixedArtifact = artifact
        self.origin = origin
        self.openInSafari = openInSafari
        super.init(nibName: nil, bundle: nil)
        if let artifact { title = "\(artifact.version) (\(artifact.build))" }
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) {
        fatalError("init(coder:) is not supported")
    }

    /// The build this screen shows.
    private var artifact: Artifact? { fixedArtifact ?? model.app?.current }

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = .systemBackground
        summary.sizingOptions = .intrinsicContentSize
        summary.view.backgroundColor = .clear
        addChild(summary)
        stack.addArrangedSubviews {
            summary.view
            Controls.label(.footnote, color: .secondaryLabel).configure {
                $0.text = StoreCopy.replacesCopy
            }
            installButton
            handoffLabel
            websiteButton
        }
        summary.didMove(toParent: self)
        if fixedArtifact == nil {
            view.addSubview(stack)
            stack.pin(to: view)
        } else {
            Controls.scrollingStack(in: self, stack: stack)
        }
    }

    override func updateProperties() {
        super.updateProperties()
        guard let artifact else {
            stack.isHidden = true
            return
        }
        stack.isHidden = false
        let installability = model.installability(of: artifact)
        summary.rootView = AnyView(
            ReleaseSummary(artifact: artifact, installability: installability)
        )
        let handoff = model.handoff.artifactID == artifact.id ? model.handoff : .idle
        installButton.isEnabled =
            installability == .installable && !Self.isRequesting(model.handoff)
        installButton.configuration?.showsActivityIndicator =
            handoff == .requestingGrant(artifactID: artifact.id)
        websiteButton.isHidden = true
        handoffLabel.textColor = .secondaryLabel
        switch handoff {
        case .idle, .requestingGrant:
            handoffLabel.text = nil
        case .requested:
            handoffLabel.text = StoreCopy.requested
        case .failed(_, let failure):
            handoffLabel.text = StoreCopy.handoff(failure)
            handoffLabel.textColor = .systemRed
            websiteButton.isHidden = failure != .handlerUnavailable
        }
    }

    private static func isRequesting(_ handoff: HandoffState) -> Bool {
        if case .requestingGrant = handoff { true } else { false }
    }

    private func install() {
        guard let artifact else { return }
        let model = model
        Task { await model.install(artifact) }
    }
}
