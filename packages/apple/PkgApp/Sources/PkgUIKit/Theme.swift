import DesignSystem
import PkgContent
import PkgFeature
import SwiftUI
import UIKit

/// pkg's navigation chrome: large titles in heavy italic Barlow over the paper or ink background.
@MainActor
enum Theme {
    static func navigationController(
        _ root: UIViewController,
        largeTitles: Bool = true
    ) -> UINavigationController {
        let navigation = UINavigationController(rootViewController: root)
        navigation.navigationBar.prefersLargeTitles = largeTitles
        style(navigation.navigationBar)
        navigation.view.backgroundColor = Palette.background
        return navigation
    }

    /// Transparent at the top of the content; once content scrolls under it, a translucent bar
    /// of the screen's own color with a hairline, so its title and buttons stay legible.
    static func style(_ bar: UINavigationBar) {
        bar.standardAppearance = barAppearance(scrolled: true)
        bar.compactAppearance = barAppearance(scrolled: true)
        bar.scrollEdgeAppearance = barAppearance(scrolled: false)
        bar.compactScrollEdgeAppearance = barAppearance(scrolled: false)
        bar.tintColor = Palette.tint
    }

    /// Gives `item` the translucent bar while hosted SwiftUI content is scrolled under it.
    /// SwiftUI reports the scroll, so this doesn't depend on UIKit finding the scroll view.
    static func setScrolled(_ scrolled: Bool, on item: UINavigationItem) {
        item.scrollEdgeAppearance = scrolled ? barAppearance(scrolled: true) : nil
        item.compactScrollEdgeAppearance = item.scrollEdgeAppearance
    }

    static func barAppearance(scrolled: Bool) -> UINavigationBarAppearance {
        let appearance = UINavigationBarAppearance()
        if scrolled {
            appearance.configureWithDefaultBackground()
            appearance.backgroundEffect = UIBlurEffect(style: .systemThinMaterial)
            appearance.backgroundColor = Palette.background.withAlphaComponent(0.72)
            appearance.shadowColor = Palette.separator
        } else {
            appearance.configureWithTransparentBackground()
        }
        // The system's large-title size, so the bar keeps its standard large and collapsed
        // heights.
        appearance.largeTitleTextAttributes = [
            .font: Typography.display(34),
            .foregroundColor: Palette.label,
        ]
        appearance.titleTextAttributes = [
            .font: UIFont.preferredFont(forTextStyle: .headline),
            .foregroundColor: Palette.label,
        ]
        return appearance
    }

    /// The member's avatar as a bar button that opens their account, as the App Store's does.
    static func accountButton(profile: ProfileModel, action: @escaping @MainActor () -> Void)
        -> UIBarButtonItem
    {
        let item = UIBarButtonItem(customView: AvatarButton(profile: profile, action: action))
        item.hidesSharedBackground = true
        return item
    }
}

/// A button showing the member's avatar. It keeps the hosting controller that draws it.
private final class AvatarButton: UIButton {
    private let avatar: UIHostingController<MemberAvatar>

    init(profile: ProfileModel, action: @escaping @MainActor () -> Void) {
        avatar = UIHostingController(rootView: MemberAvatar(model: profile, side: 34))
        super.init(frame: .zero)
        addAction(UIAction { _ in action() }, for: .primaryActionTriggered)
        avatar.view.backgroundColor = .clear
        avatar.view.isUserInteractionEnabled = false
        addSubview(avatar.view)
        avatar.view.translatesAutoresizingMaskIntoConstraints = false
        NSLayoutConstraint.activate([
            avatar.view.widthAnchor.constraint(equalToConstant: 34),
            avatar.view.heightAnchor.constraint(equalToConstant: 34),
            avatar.view.centerXAnchor.constraint(equalTo: centerXAnchor),
            avatar.view.centerYAnchor.constraint(equalTo: centerYAnchor),
            widthAnchor.constraint(equalToConstant: 40),
            heightAnchor.constraint(equalToConstant: 40),
        ])
        accessibilityLabel = "Account"
        accessibilityIdentifier = "account.open"
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) {
        fatalError("init(coder:) is not supported")
    }
}
