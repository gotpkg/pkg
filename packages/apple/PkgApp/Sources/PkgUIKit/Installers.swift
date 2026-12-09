import Configurable
import DesignSystem
import Layout
import PkgContent
import PkgDomain
import PkgFeature
import UIKit

/// Installation from a list row: one app model per app, kept so a row shows its request's
/// progress, shared by the Apps and Updates tabs.
@MainActor
final class Installers {
    private let scope: SignedInScope
    private var models: [String: AppDetailModel] = [:]

    init(scope: SignedInScope) {
        self.scope = scope
    }

    func model(for app: CatalogApp) -> AppDetailModel {
        if let model = models[app.id] { return model }
        let model = scope.appDetail(app.id, app: app)
        models[app.id] = model
        return model
    }

    /// Requests `app`'s current build and tells the person what happened over `controller`.
    func install(_ app: CatalogApp, from controller: UIViewController) {
        guard let current = app.current else { return }
        let model = model(for: app)
        Task { [weak controller] in
            await model.install(current)
            guard let controller else { return }
            switch model.handoff {
            case .requested(let id, _) where id == current.id:
                HandoffBanner.show(PkgCopy.requestedBriefly(app.name), over: controller)
            case .failed(let id, let failure) where id == current.id:
                let alert = Controls.alert(
                    title: "Couldn't Request \(app.name)",
                    message: PkgCopy.handoff(failure)
                ) {}
                controller.topmostPresented.present(alert, animated: true)
            default:
                break
            }
        }
    }
}

/// A short message in a glass capsule above the tab bar, gone after a few seconds.
@MainActor
enum HandoffBanner {
    static func show(_ text: String, over controller: UIViewController) {
        guard let host = controller.tabBarController?.view ?? controller.view else { return }
        let label = Controls.label(.subheadline).configure {
            $0.text = text
            $0.textAlignment = .center
        }
        let effect = UIVisualEffectView(effect: UIGlassEffect())
        effect.cornerConfiguration = .capsule()
        effect.contentView.addSubview(label)
        label.pin(
            to: effect.contentView,
            insets: NSDirectionalEdgeInsets(top: 12, leading: 20, bottom: 12, trailing: 20)
        )
        effect.accessibilityIdentifier = "handoff.banner"
        host.addSubview(effect)
        let bottom = controller.tabBarController?.tabBar.frame.height ?? 0
        effect.layout {
            $0.centerXAnchor == host.centerXAnchor
            $0.leadingAnchor >= host.safeAreaLayoutGuide.leadingAnchor + Spacing.relaxed
            $0.trailingAnchor <= host.safeAreaLayoutGuide.trailingAnchor - Spacing.relaxed
            $0.bottomAnchor == host.bottomAnchor - (bottom + 12)
        }
        effect.alpha = 0
        effect.transform = CGAffineTransform(translationX: 0, y: 16)
        UIAccessibility.post(notification: .announcement, argument: text)
        UIView.animate(springDuration: 0.4) {
            effect.alpha = 1
            effect.transform = .identity
        }
        Task {
            try? await Task.sleep(for: .seconds(4))
            UIView.animate(withDuration: 0.3) {
                effect.alpha = 0
            } completion: { _ in
                effect.removeFromSuperview()
            }
        }
    }
}
