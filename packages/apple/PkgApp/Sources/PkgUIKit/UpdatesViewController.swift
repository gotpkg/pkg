import DesignSystem
import Layout
import PkgContent
import PkgDomain
import PkgFeature
import SwiftUI
import UIKit

/// The builds waiting for the member, and the builds their apps reported running, as the App
/// Store's App Updates list them.
final class UpdatesViewController: UIViewController, UICollectionViewDelegate {
    private enum Section: Hashable {
        case available
        case reported
    }

    private enum Item: Hashable {
        case update(String)
        case upToDate
        case installation(String)
        /// What the reported list is, or why it failed, under it.
        case about
    }

    private let scope: SignedInScope
    private let installers: Installers
    private var catalog: CatalogModel { scope.catalog }
    private var installations: InstallationsModel { scope.installations }
    private var updates: [CatalogApp] = []
    private var reported: [ReportedInstallation] = []
    private lazy var collectionView = UICollectionView(
        frame: .zero,
        collectionViewLayout: makeLayout()
    )
    private var dataSource: UICollectionViewDiffableDataSource<Section, Item>?
    private var configuredWidth: CGFloat = 0
    private var showsFailure = false
    private var showsUpToDate = false

    init(scope: SignedInScope, installers: Installers) {
        self.scope = scope
        self.installers = installers
        super.init(nibName: nil, bundle: nil)
        title = "Updates"
        navigationItem.largeTitleDisplayMode = .inline
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) {
        fatalError("init(coder:) is not supported")
    }

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = Palette.background
        collectionView.backgroundColor = .clear
        collectionView.delegate = self
        collectionView.accessibilityIdentifier = "installations.list"
        view.addSubview(collectionView)
        collectionView.fill(self)
        let catalog = catalog
        let installations = installations
        collectionView.refreshControl = UIRefreshControl(
            frame: .zero,
            primaryAction: UIAction { _ in
                catalog.refresh()
                installations.refresh()
            }
        )
        dataSource = makeDataSource()
    }

    override func viewDidAppear(_ animated: Bool) {
        super.viewDidAppear(animated)
        catalog.activate()
        installations.activate()
    }

    override func viewDidDisappear(_ animated: Bool) {
        super.viewDidDisappear(animated)
        installations.deactivate()
    }

    override func updateProperties() {
        super.updateProperties()
        if catalog.status != .loading, installations.status != .loading {
            collectionView.refreshControl?.endRefreshing()
        }
        let updates = catalog.apps.filter { $0.caller.updateAvailable && $0.current != nil }
        let reported = installations.installations
        let failed =
            if case .failed = installations.status { true } else {
                installations.deletionFailure != nil
            }
        let upToDate = updates.isEmpty && catalog.status == .loaded
        guard
            updates != self.updates || reported != self.reported || failed != showsFailure
                || upToDate != showsUpToDate
        else { return }
        self.updates = updates
        self.reported = reported
        showsFailure = failed
        showsUpToDate = upToDate
        var snapshot = NSDiffableDataSourceSnapshot<Section, Item>()
        snapshot.appendSections([.available, .reported])
        snapshot.appendItems(
            upToDate ? [.upToDate] : updates.map { .update($0.id) },
            toSection: .available
        )
        snapshot.appendItems(
            reported.map { .installation($0.id) } + (failed ? [.about] : []),
            toSection: .reported
        )
        snapshot.reconfigureItems(snapshot.itemIdentifiers)
        dataSource?.apply(snapshot, animatingDifferences: view.window != nil)
    }

    /// Margins and columns follow the width, so a new width configures every row again.
    override func viewDidLayoutSubviews() {
        super.viewDidLayoutSubviews()
        let width = collectionView.bounds.width
        guard width != configuredWidth, let dataSource else { return }
        configuredWidth = width
        var snapshot = dataSource.snapshot()
        snapshot.reconfigureItems(snapshot.itemIdentifiers)
        dataSource.apply(snapshot, animatingDifferences: false)
    }

    func collectionView(_ collectionView: UICollectionView, didSelectItemAt indexPath: IndexPath) {
        collectionView.deselectItem(at: indexPath, animated: true)
        let app: CatalogApp? =
            switch dataSource?.itemIdentifier(for: indexPath) {
            case .update(let id): updates.first { $0.id == id }
            case .installation(let id):
                reported.first { $0.id == id }?.appID.flatMap { appID in
                    catalog.apps.first { $0.id == appID }
                }
            case .upToDate, .about, nil: nil
            }
        guard let app else { return }
        navigationController?.pushViewController(
            AppDetailViewController(model: scope.appDetail(app.id, app: app), scope: scope),
            animated: true
        )
    }

    private func makeDataSource() -> UICollectionViewDiffableDataSource<Section, Item> {
        let update = UICollectionView.CellRegistration<UICollectionViewListCell, String> {
            [weak self] cell, indexPath, id in
            guard let self, let app = updates.first(where: { $0.id == id }) else { return }
            let installer = installers.model(for: app)
            cell.contentConfiguration = UIHostingConfiguration {
                UpdateRow(
                    app: app,
                    artworks: self.scope.artwork,
                    installer: installer,
                    showsSeparator: indexPath.item < self.updates.count - 1
                ) { [weak self] in
                    guard let self else { return }
                    installers.install(app, from: self)
                }
            }
            .margins(.vertical, 0)
            .margins(.horizontal, 0)
            cell.backgroundConfiguration = .clear()
            cell.accessibilityIdentifier = "updates.app.\(id)"
        }
        let upToDate = UICollectionView.CellRegistration<UICollectionViewListCell, Item> {
            cell,
            _,
            _ in
            cell.contentConfiguration = UIHostingConfiguration { UpToDate() }
                .margins(.vertical, 0)
                .margins(.horizontal, 0)
            cell.backgroundConfiguration = .clear()
        }
        let installation = UICollectionView.CellRegistration<UICollectionViewListCell, String> {
            [weak self] cell, indexPath, id in
            guard let self, let installation = reported.first(where: { $0.id == id }) else {
                return
            }
            let app = installation.appID.flatMap { appID in
                self.catalog.apps.first { $0.id == appID }
            }
            cell.contentConfiguration = UIHostingConfiguration {
                InstallationRow(
                    installation: installation,
                    app: app,
                    artworks: self.scope.artwork,
                    showsSeparator: indexPath.item < self.reported.count - 1
                )
            }
            .margins(.vertical, 0)
            .margins(.horizontal, 0)
            cell.backgroundConfiguration = .clear()
            cell.accessibilityIdentifier = "installations.row.\(id)"
        }
        let header = UICollectionView.SupplementaryRegistration<UICollectionViewListCell>(
            elementKind: UICollectionView.elementKindSectionHeader
        ) { [weak self] cell, _, indexPath in
            let section = self?.dataSource?.sectionIdentifier(for: indexPath.section)
            cell.contentConfiguration = UIHostingConfiguration {
                VStack(alignment: .leading, spacing: 4) {
                    SectionTitle("Recently Run")
                    Text(
                        "The newest build each of your apps reported running. Not every app reports."
                    )
                    .font(.footnote)
                    .foregroundStyle(Color.pkgSecondaryLabel)
                    .fixedSize(horizontal: false, vertical: true)
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                .accessibilityIdentifier("installations.status")
            }
            // A list's header ignores the section's insets; a grid's follows them.
            .margins(.leading, (self?.isTwoColumn ?? false) ? 0 : CatalogViewController.sideMargin)
            .margins(.trailing, 0)
            .margins(.top, section == .reported ? 12 : 0)
            .margins(.bottom, 6)
            cell.backgroundConfiguration = .clear()
        }
        let installations = installations
        let about = UICollectionView.CellRegistration<UICollectionViewListCell, Item> {
            cell,
            _,
            _ in
            cell.contentConfiguration = UIHostingConfiguration {
                InstallationsFooter(model: installations)
            }
            .margins(.vertical, 0)
            .margins(.horizontal, 0)
            cell.backgroundConfiguration = .clear()
        }
        let dataSource = UICollectionViewDiffableDataSource<Section, Item>(
            collectionView: collectionView
        ) { collectionView, indexPath, item in
            switch item {
            case .update(let id):
                collectionView.dequeueConfiguredReusableCell(
                    using: update,
                    for: indexPath,
                    item: id
                )
            case .upToDate:
                collectionView.dequeueConfiguredReusableCell(
                    using: upToDate,
                    for: indexPath,
                    item: item
                )
            case .installation(let id):
                collectionView.dequeueConfiguredReusableCell(
                    using: installation,
                    for: indexPath,
                    item: id
                )
            case .about:
                collectionView.dequeueConfiguredReusableCell(
                    using: about,
                    for: indexPath,
                    item: item
                )
            }
        }
        dataSource.supplementaryViewProvider = { collectionView, _, indexPath in
            collectionView.dequeueConfiguredReusableSupplementary(using: header, for: indexPath)
        }
        return dataSource
    }

    private func makeLayout() -> UICollectionViewCompositionalLayout {
        UICollectionViewCompositionalLayout { [weak self] index, environment in
            let isReported = index == 1
            let width = environment.container.effectiveContentSize.width
            let margin = CatalogViewController.sideMargin
            let section: NSCollectionLayoutSection
            if width >= Self.twoColumnWidth {
                section = Self.gridSection(hasHeader: isReported)
            } else {
                var configuration = UICollectionLayoutListConfiguration(appearance: .plain)
                configuration.backgroundColor = .clear
                configuration.showsSeparators = false
                configuration.headerMode = isReported ? .supplementary : .none
                configuration.headerTopPadding = 0
                if isReported {
                    configuration.trailingSwipeActionsConfigurationProvider = { indexPath in
                        self?.deleteAction(at: indexPath)
                    }
                }
                section = NSCollectionLayoutSection.list(
                    using: configuration,
                    layoutEnvironment: environment
                )
            }
            // A single column keeps a readable width under the large title.
            section.contentInsets = NSDirectionalEdgeInsets(
                top: 0,
                leading: margin,
                bottom: isReported ? 48 : 20,
                trailing: width >= Self.twoColumnWidth ? margin : max(margin, width - margin - 680)
            )
            return section
        }
    }

    /// From this width the rows sit in two columns, as All Apps' do.
    private static let twoColumnWidth: CGFloat = 780

    private var isTwoColumn: Bool { collectionView.bounds.width >= Self.twoColumnWidth }

    private static func gridSection(hasHeader: Bool) -> NSCollectionLayoutSection {
        let item = NSCollectionLayoutItem(
            layoutSize: NSCollectionLayoutSize(
                widthDimension: .fractionalWidth(0.5),
                heightDimension: .estimated(120)
            )
        )
        let group = NSCollectionLayoutGroup.horizontal(
            layoutSize: NSCollectionLayoutSize(
                widthDimension: .fractionalWidth(1),
                heightDimension: .estimated(120)
            ),
            repeatingSubitem: item,
            count: 2
        )
        group.interItemSpacing = .fixed(28)
        let section = NSCollectionLayoutSection(group: group)
        if hasHeader {
            section.boundarySupplementaryItems = [
                NSCollectionLayoutBoundarySupplementaryItem(
                    layoutSize: NSCollectionLayoutSize(
                        widthDimension: .fractionalWidth(1),
                        heightDimension: .estimated(60)
                    ),
                    elementKind: UICollectionView.elementKindSectionHeader,
                    alignment: .top
                )
            ]
        }
        return section
    }

    func collectionView(
        _ collectionView: UICollectionView,
        contextMenuConfigurationForItemsAt indexPaths: [IndexPath],
        point: CGPoint
    ) -> UIContextMenuConfiguration? {
        guard let indexPath = indexPaths.first,
            case .installation(let id) = dataSource?.itemIdentifier(for: indexPath),
            let installation = reported.first(where: { $0.id == id })
        else { return nil }
        let model = installations
        return UIContextMenuConfiguration(actionProvider: { _ in
            UIMenu(children: [
                UIAction(
                    title: "Delete",
                    image: UIImage(systemName: "trash"),
                    attributes: .destructive
                ) {
                    _ in Task { await model.delete(installation) }
                }
            ])
        })
    }

    private func deleteAction(at indexPath: IndexPath) -> UISwipeActionsConfiguration? {
        guard case .installation(let id) = dataSource?.itemIdentifier(for: indexPath),
            let installation = reported.first(where: { $0.id == id })
        else { return nil }
        let model = installations
        let delete = UIContextualAction(style: .destructive, title: "Delete") { _, _, done in
            Task {
                await model.delete(installation)
                done(true)
            }
        }
        return UISwipeActionsConfiguration(actions: [delete])
    }
}

/// An app with a newer build for the member: what changed and the Update action.
struct UpdateRow: View {
    let app: CatalogApp
    let artworks: ArtworkStore
    let installer: AppDetailModel
    let showsSeparator: Bool
    let install: () -> Void
    @State private var expanded = false

    var body: some View {
        let installability = app.current.map(installer.installability(of:))
        let action = AppAction(app: app, installability: installability, handoff: installer.handoff)
        VStack(alignment: .leading, spacing: 10) {
            HStack(spacing: 14) {
                AppIcon(artworks.artwork[app.id], side: 56)
                VStack(alignment: .leading, spacing: 2) {
                    let status = RowStatus(app: app, installability: installability)
                    Text(app.name).font(.body.weight(.semibold)).lineLimit(1)
                    HStack(spacing: 5) {
                        if let symbol = status.symbol {
                            Image(systemName: symbol).imageScale(.small)
                        }
                        ViewThatFits(in: .horizontal) {
                            Text(status.text).lineLimit(1)
                            Text(status.shortText).lineLimit(1)
                        }
                    }
                    .font(.footnote.weight(.semibold))
                    .foregroundStyle(status.color)
                    if let current = app.current {
                        Text(current.publishedAt.formatted(.relative(presentation: .named)))
                            .font(.footnote)
                            .foregroundStyle(Color.pkgSecondaryLabel)
                    }
                }
                Spacer(minLength: 8)
                if action != .unavailable {
                    ActionCapsule(action, style: .tinted, perform: install)
                }
            }
            if let notes = app.current?.notes, !notes.isEmpty {
                Text(notes)
                    .font(.subheadline)
                    .foregroundStyle(Color.pkgLabel)
                    .lineLimit(expanded ? nil : 2)
                    .fixedSize(horizontal: false, vertical: true)
                    .onTapGesture { withAnimation(.snappy) { expanded.toggle() } }
            }
        }
        .padding(.vertical, 14)
        .overlay(alignment: .bottom) {
            if showsSeparator { Rectangle().fill(Color.pkgSeparator).frame(height: 1 / 3) }
        }
        .onAppear { artworks.load(app) }
    }
}

/// A build an app reported running on the member's devices.
struct InstallationRow: View {
    let installation: ReportedInstallation
    let app: CatalogApp?
    let artworks: ArtworkStore
    let showsSeparator: Bool

    var body: some View {
        HStack(spacing: 14) {
            AppIcon(installation.appID.flatMap { artworks.artwork[$0] }, side: 44)
            VStack(alignment: .leading, spacing: 2) {
                Text(installation.appName ?? installation.bundleID)
                    .font(.body.weight(.semibold))
                    .lineLimit(1)
                Text(
                    "Version \(installation.version) (\(installation.build)) ran \(installation.lastSeenAt.formatted(.relative(presentation: .named)))"
                )
                .font(.footnote)
                .foregroundStyle(Color.pkgSecondaryLabel)
                .lineLimit(2)
                if installation.updateAvailable, let current = app?.current {
                    Label(
                        "\(current.version) (\(current.build)) is available",
                        systemImage: "arrow.down.circle.fill"
                    )
                    .font(.footnote.weight(.semibold))
                    .foregroundStyle(Color.pkgTint)
                }
            }
            Spacer(minLength: 0)
        }
        .padding(.vertical, 10)
        .overlay(alignment: .bottom) {
            if showsSeparator {
                Rectangle().fill(Color.pkgSeparator).frame(height: 1 / 3).padding(.leading, 58)
            }
        }
        .contentShape(.rect)
        .onAppear { if let app { artworks.load(app) } }
    }
}

/// Every app is current.
struct UpToDate: View {
    var body: some View {
        HStack(spacing: 12) {
            Image(systemName: "checkmark.seal.fill")
                .font(.title2)
                .foregroundStyle(Color.pkgSuccess)
            VStack(alignment: .leading, spacing: 2) {
                Text("You're up to date").font(.body.weight(.semibold))
                Text("Every app that reports to pkg runs its newest build.")
                    .font(.caption)
                    .foregroundStyle(Color.pkgSecondaryLabel)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(16)
        .background(Color.pkgSurface, in: .rect(cornerRadius: 18, style: .continuous))
        .padding(.vertical, 6)
    }
}

/// What the reported list is, or why it failed.
struct InstallationsFooter: View {
    let model: InstallationsModel

    var body: some View {
        Group {
            if case .failed(let failure) = model.status {
                Text(PkgCopy.failure(failure)).foregroundStyle(Color.pkgDanger)
            } else if let failure = model.deletionFailure {
                Text(PkgCopy.failure(failure)).foregroundStyle(Color.pkgDanger)
            }
        }
        .font(.footnote)
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(.top, 12)
    }
}
