import Configurable
import DesignSystem
import Layout
import PkgContent
import PkgDomain
import PkgFeature
import SwiftUI
import UIKit

/// The member's account, as a sheet from their avatar: profile, notifications, pkg's own
/// updates, the server connection, and pkg's acknowledgements.
final class AccountViewController: UIViewController, UICollectionViewDelegate {
    private enum Section: Hashable {
        case profile
        case notifications
        case pkg
        case server
        case about
    }

    private enum Item: Hashable {
        case profile
        case notifications
        case openSettings
        case selfUpdate
        case server
        case switchServer
        case signOut
        case acknowledgements
    }

    private let scope: SignedInScope
    private let session: ServerSession
    private let dependencies: RootViewController.Dependencies
    private let photos: ProfilePhotoFlow
    private var profile: ProfileModel { scope.profile }
    private var notifications: NotificationsModel { scope.notifications }
    private lazy var collectionView = UICollectionView(
        frame: .zero,
        collectionViewLayout: makeLayout()
    )
    private var dataSource: UICollectionViewDiffableDataSource<Section, Item>?
    private let notificationsSwitch = UISwitch().configure {
        $0.accessibilityIdentifier = "account.notifications"
        $0.onTintColor = Palette.tint
    }

    init(
        scope: SignedInScope,
        session: ServerSession,
        dependencies: RootViewController.Dependencies
    ) {
        self.scope = scope
        self.session = session
        self.dependencies = dependencies
        photos = ProfilePhotoFlow(model: scope.profile)
        super.init(nibName: nil, bundle: nil)
        title = "Account"
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) {
        fatalError("init(coder:) is not supported")
    }

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = Palette.background
        navigationItem.rightBarButtonItem = UIBarButtonItem(
            systemItem: .close,
            primaryAction: UIAction { [weak self] _ in self?.dismiss(animated: true) }
        )
        let notifications = notifications
        notificationsSwitch.addAction(
            UIAction { [weak notificationsSwitch] _ in
                let on = notificationsSwitch?.isOn == true
                Task { on ? await notifications.turnOn() : await notifications.turnOff() }
            },
            for: .valueChanged
        )
        collectionView.backgroundColor = .clear
        collectionView.delegate = self
        view.addSubview(collectionView)
        collectionView.pin(to: view)
        dataSource = makeDataSource()
    }

    override func viewDidAppear(_ animated: Bool) {
        super.viewDidAppear(animated)
        profile.activate()
    }

    override func viewDidDisappear(_ animated: Bool) {
        super.viewDidDisappear(animated)
        profile.deactivate()
    }

    override func updateProperties() {
        super.updateProperties()
        let status = notifications.status
        notificationsSwitch.isOn = status == .on || status == .turningOn
        notificationsSwitch.isEnabled =
            status != .turningOn && status != .turningOff && status != .unavailableInThisBuild
        var snapshot = NSDiffableDataSourceSnapshot<Section, Item>()
        snapshot.appendSections([.profile, .notifications])
        snapshot.appendItems([.profile], toSection: .profile)
        snapshot.appendItems(
            status == .denied ? [.notifications, .openSettings] : [.notifications],
            toSection: .notifications
        )
        if dependencies.selfUpdate != nil {
            snapshot.appendSections([.pkg])
            snapshot.appendItems([.selfUpdate], toSection: .pkg)
        }
        snapshot.appendSections([.server, .about])
        snapshot.appendItems([.server, .switchServer, .signOut], toSection: .server)
        snapshot.appendItems([.acknowledgements], toSection: .about)
        // Read what the rows show, so a change reconfigures them.
        _ = (profile.member, profile.change, profile.status, dependencies.selfUpdate?.summary)
        snapshot.reconfigureItems(snapshot.itemIdentifiers)
        dataSource?.apply(snapshot, animatingDifferences: false)
    }

    func collectionView(_ collectionView: UICollectionView, shouldSelectItemAt indexPath: IndexPath)
        -> Bool
    {
        switch dataSource?.itemIdentifier(for: indexPath) {
        case .openSettings, .selfUpdate, .switchServer, .signOut, .acknowledgements: true
        default: false
        }
    }

    func collectionView(_ collectionView: UICollectionView, didSelectItemAt indexPath: IndexPath) {
        collectionView.deselectItem(at: indexPath, animated: true)
        switch dataSource?.itemIdentifier(for: indexPath) {
        case .openSettings: dependencies.openSystemSettings()
        case .selfUpdate: runSelfUpdate()
        case .switchServer: switchServer()
        case .signOut: confirmSignOut(from: collectionView.cellForItem(at: indexPath))
        case .acknowledgements: showAcknowledgements()
        default: break
        }
    }

    private func makeLayout() -> UICollectionViewCompositionalLayout {
        UICollectionViewCompositionalLayout { [weak self] index, environment in
            var configuration = UICollectionLayoutListConfiguration(appearance: .insetGrouped)
            configuration.backgroundColor = .clear
            configuration.footerMode =
                self?.footer(for: self?.dataSource?.sectionIdentifier(for: index)) == nil
                ? .none : .supplementary
            configuration.separatorConfiguration.color = Palette.separator
            let section = NSCollectionLayoutSection.list(
                using: configuration,
                layoutEnvironment: environment
            )
            let width = environment.container.effectiveContentSize.width
            if width > 700 {
                let inset = (width - 640) / 2
                section.contentInsets.leading = inset
                section.contentInsets.trailing = inset
            }
            return section
        }
    }

    private func footer(for section: Section?) -> String? {
        switch section {
        case .notifications:
            PkgCopy.notifications(notifications.status)
                ?? "Get a notification when this server publishes a build."
        case .server:
            "pkg trusts \(scope.connection.origin.description) with your sign-in."
        case .profile:
            if case .failed(let failure) = profile.change {
                PkgCopy.failure(failure)
            } else if case .failed(let failure) = profile.status {
                PkgCopy.failure(failure)
            } else {
                nil
            }
        default: nil
        }
    }

    private func makeDataSource() -> UICollectionViewDiffableDataSource<Section, Item> {
        let row = UICollectionView.CellRegistration<UICollectionViewListCell, Item> {
            [weak self] cell, _, item in
            self?.configure(cell, for: item)
        }
        let footer = UICollectionView.SupplementaryRegistration<UICollectionViewListCell>(
            elementKind: UICollectionView.elementKindSectionFooter
        ) { [weak self] cell, _, indexPath in
            var content = UIListContentConfiguration.footer()
            content.text = self?.footer(
                for: self?.dataSource?.sectionIdentifier(for: indexPath.section)
            )
            content.textProperties.color = Palette.secondaryLabel
            cell.contentConfiguration = content
        }
        let dataSource = UICollectionViewDiffableDataSource<Section, Item>(
            collectionView: collectionView
        ) { collectionView, indexPath, item in
            collectionView.dequeueConfiguredReusableCell(using: row, for: indexPath, item: item)
        }
        dataSource.supplementaryViewProvider = { collectionView, _, indexPath in
            collectionView.dequeueConfiguredReusableSupplementary(using: footer, for: indexPath)
        }
        return dataSource
    }

    private func configure(_ cell: UICollectionViewListCell, for item: Item) {
        var background = UIBackgroundConfiguration.listCell()
        background.backgroundColor = Palette.surface
        cell.backgroundConfiguration = background
        cell.accessories = []
        var content = UIListContentConfiguration.cell()
        content.textProperties.color = Palette.label
        content.secondaryTextProperties.color = Palette.secondaryLabel
        content.imageProperties.tintColor = Palette.tint
        switch item {
        case .profile:
            let profile = profile
            cell.contentConfiguration = UIHostingConfiguration { ProfileSummary(model: profile) }
            cell.accessories = [
                .customView(
                    configuration: .init(customView: editButton(), placement: .trailing())
                )
            ]
            return
        case .notifications:
            content.text = "New Build Notifications"
            content.image = UIImage(systemName: "bell.badge.fill")
            cell.accessories = [
                .customView(
                    configuration: .init(customView: notificationsSwitch, placement: .trailing())
                )
            ]
        case .openSettings:
            content.text = "Open Settings"
            content.textProperties.color = Palette.tint
            cell.accessibilityIdentifier = "account.openSettings"
        case .selfUpdate:
            let summary = dependencies.selfUpdate?.summary ?? .notChecked
            content = .subtitleCell()
            content.text = "pkg Updates"
            content.secondaryText = PkgCopy.selfUpdate(summary)
            content.secondaryTextProperties.color = Palette.secondaryLabel
            content.image = UIImage(systemName: "shippingbox.fill")
            content.imageProperties.tintColor = Palette.tint
            let available = if case .available = summary { true } else { false }
            let button = Controls.capsuleButton(
                available ? "Install" : "Check",
                prominent: available
            ) { [weak self] in self?.runSelfUpdate() }
            cell.accessories = [
                .customView(configuration: .init(customView: button, placement: .trailing()))
            ]
            cell.accessibilityIdentifier =
                available ? "account.updateInstall" : "account.updateCheck"
        case .server:
            content = .subtitleCell()
            content.text = scope.connection.origin.host
            content.secondaryText = "Signed in"
            content.secondaryTextProperties.color = Palette.secondaryLabel
            content.image = UIImage(systemName: "server.rack")
            content.imageProperties.tintColor = Palette.tint
            cell.accessibilityIdentifier = "account.server"
        case .switchServer:
            content.text = "Switch Server"
            content.textProperties.color = Palette.tint
            // Every row of the section has an icon, so its separators line up.
            content.image = UIImage(systemName: "arrow.left.arrow.right")
            cell.accessibilityIdentifier = "account.switchServer"
        case .signOut:
            content.text = "Sign Out"
            content.textProperties.color = Palette.danger
            content.image = UIImage(systemName: "rectangle.portrait.and.arrow.right")
            content.imageProperties.tintColor = Palette.danger
            cell.accessibilityIdentifier = "account.signOut"
        case .acknowledgements:
            content.text = "Acknowledgements"
            cell.accessories = [.disclosureIndicator()]
            cell.accessibilityIdentifier = "account.acknowledgements"
        }
        cell.contentConfiguration = content
    }

    /// The profile's menu behind a Liquid Glass "…" button, as menus are shown across iOS.
    private func editButton() -> UIButton {
        var configuration = UIButton.Configuration.glass()
        configuration.image = UIImage(systemName: "ellipsis")
        configuration.cornerStyle = .capsule
        configuration.baseForegroundColor = Palette.label
        configuration.contentInsets = NSDirectionalEdgeInsets(
            top: 10,
            leading: 10,
            bottom: 10,
            trailing: 10
        )
        let button = UIButton(configuration: configuration)
        button.accessibilityIdentifier = "account.edit"
        button.accessibilityLabel = "Edit Profile"
        button.showsMenuAsPrimaryAction = true
        button.menu = UIMenu(children: [
            UIDeferredMenuElement.uncached { [weak self] completion in
                guard let self else { return completion([]) }
                let rename = UIAction(title: "Edit Name", image: UIImage(systemName: "pencil")) {
                    [weak self] _ in self?.editName()
                }
                completion([rename] + photos.menuActions(presenter: self))
            }
        ])
        return button
    }

    private func runSelfUpdate() {
        guard let selfUpdate = dependencies.selfUpdate else { return }
        if case .available = selfUpdate.summary {
            selfUpdate.installUpdate()
        } else {
            selfUpdate.checkForUpdates()
        }
    }

    private func editName() {
        let profile = profile
        let alert = UIAlertController(title: "Your Name", message: nil, preferredStyle: .alert)
        alert.addTextField { $0.text = profile.member?.name }
        alert.addAction(UIAlertAction(title: "Cancel", style: .cancel))
        alert.addAction(
            UIAlertAction(title: "Save", style: .default) { [weak alert] _ in
                let name = alert?.textFields?.first?.text ?? ""
                Task { await profile.rename(to: name) }
            }
        )
        present(alert, animated: true)
    }

    private func switchServer() {
        let session = session
        let discovery = dependencies.discovery
        let presenter = presentingViewController
        dismiss(animated: true) {
            let connect = ConnectViewController(
                model: ConnectModel(session: session, discovery: discovery),
                isModal: true
            )
            presenter?.present(
                Theme.navigationController(connect, largeTitles: false),
                animated: true
            )
        }
    }

    private func showAcknowledgements() {
        navigationController?.pushViewController(
            AcknowledgementsViewController(text: dependencies.acknowledgements()),
            animated: true
        )
    }

    private func confirmSignOut(from source: UIView?) {
        let session = session
        let sheet = UIAlertController(
            title: "Sign Out of \(scope.connection.origin.host)?",
            message:
                "pkg removes its sign-in, notifications, and the credential apps use to update themselves from this iPhone.",
            preferredStyle: .actionSheet
        )
        sheet.addAction(
            UIAlertAction(title: "Sign Out", style: .destructive) { [weak self] _ in
                self?.dismiss(animated: true) {
                    Task { await session.signOut() }
                }
            }
        )
        sheet.addAction(UIAlertAction(title: "Cancel", style: .cancel))
        sheet.popoverPresentationController?.sourceView = source ?? view
        present(sheet, animated: true)
    }
}

/// The member's avatar, name and address at the top of their account.
struct ProfileSummary: View {
    let model: ProfileModel

    var body: some View {
        HStack(spacing: 14) {
            MemberAvatar(model: model, side: 60)
            VStack(alignment: .leading, spacing: 2) {
                Text(model.member?.name ?? " ")
                    .font(.pkgHeading(22, relativeTo: .title3))
                    .foregroundStyle(Color.pkgLabel)
                    .accessibilityIdentifier("account.name")
                Text(model.member?.email ?? " ")
                    .font(.subheadline)
                    .foregroundStyle(Color.pkgSecondaryLabel)
                if model.member?.isAdministrator == true {
                    Text("ADMINISTRATOR")
                        .font(.pkgEyebrow(12, relativeTo: .caption))
                        .tracking(0.8)
                        .foregroundStyle(Color.pkgTint)
                        .padding(.top, 2)
                }
            }
            Spacer(minLength: 0)
        }
        .padding(.vertical, 6)
    }
}
