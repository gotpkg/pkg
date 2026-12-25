import DesignSystem
import Layout
import PkgContent
import PkgDomain
import PkgFeature
import SwiftUI
import UIKit

/// The builds waiting for the member, as the App Store's App Updates list them. Reported
/// installations are on the website.
final class UpdatesViewController: UIViewController, UICollectionViewDelegate {
    private enum Item: Hashable {
        case update(String)
        case upToDate
        case checkingCatalog
    }

    private let scope: SignedInScope
    private let installers: Installers
    private var catalog: CatalogModel { scope.catalog }
    private var updates: [CatalogApp] = []
    private lazy var collectionView = UICollectionView(
        frame: .zero,
        collectionViewLayout: makeLayout()
    )
    private var dataSource: UICollectionViewDiffableDataSource<Int, Item>?
    private var configuredWidth: CGFloat = 0
    private var showsUpToDate = false
    private var showsCheckingCatalog = false
    private var catalogFailure = false

    init(scope: SignedInScope, installers: Installers) {
        self.scope = scope
        self.installers = installers
        super.init(nibName: nil, bundle: nil)
        title = "Updates"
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
        collectionView.accessibilityIdentifier = "updates.list"
        view.addSubview(collectionView)
        collectionView.fill(self)
        let catalog = catalog
        collectionView.refreshControl = UIRefreshControl(
            frame: .zero,
            primaryAction: UIAction { [weak self] _ in
                catalog.refresh()
                self?.scope.localObservations?.refresh(
                    catalog.apps,
                    catalogComplete: false
                )
            }
        )
        dataSource = makeDataSource()
    }

    override func viewDidAppear(_ animated: Bool) {
        super.viewDidAppear(animated)
        catalog.activate()
    }

    override func updateProperties() {
        super.updateProperties()
        if catalog.status != .loading { collectionView.refreshControl?.endRefreshing() }
        let completeApps = scope.localObservations?.accessibleApps
        let updates =
            catalog.status == .loaded
            ? (completeApps ?? (catalog.hasMore ? [] : catalog.apps)).filter { app in
                app.current.map { current in
                    current.installability(
                        onOS: scope.osVersion,
                        at: .now
                    ) == .installable
                        && scope.localObservations?.state(for: app)
                            .updateAvailability(for: current) == .update
                } ?? false
            } : []
        let checking =
            catalog.status == .loaded && catalog.hasMore && completeApps == nil
            && scope.localObservations != nil
        let failed = scope.localObservations?.catalogLoadFailed ?? false
        let upToDate = updates.isEmpty && catalog.status == .loaded && !checking
        guard
            updates != self.updates || upToDate != showsUpToDate
                || checking != showsCheckingCatalog || failed != catalogFailure
        else { return }
        self.updates = updates
        showsUpToDate = upToDate
        showsCheckingCatalog = checking
        catalogFailure = failed
        var snapshot = NSDiffableDataSourceSnapshot<Int, Item>()
        snapshot.appendSections([0])
        snapshot.appendItems(
            checking ? [.checkingCatalog] : upToDate ? [.upToDate] : updates.map { .update($0.id) }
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
        guard case .update(let id) = dataSource?.itemIdentifier(for: indexPath),
            let app = updates.first(where: { $0.id == id })
        else { return }
        navigationController?.pushViewController(
            AppDetailViewController(model: scope.appDetail(app.id, app: app), scope: scope),
            animated: true
        )
    }

    private func makeDataSource() -> UICollectionViewDiffableDataSource<Int, Item> {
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
            .margins(.all, 0)
            cell.backgroundConfiguration = .clear()
            cell.accessibilityIdentifier = "updates.app.\(id)"
        }
        let checkingCatalog = UICollectionView.CellRegistration<UICollectionViewListCell, Item> {
            [weak self] cell, _, _ in
            let failed = self?.scope.localObservations?.catalogLoadFailed ?? false
            cell.contentConfiguration = UIHostingConfiguration {
                Text(
                    failed
                        ? "Couldn't check every app on this server. Refresh to try again."
                        : "Checking this server's apps…"
                )
                .font(.footnote)
                .foregroundStyle(Color.pkgSecondaryLabel)
                .padding(.vertical, 18)
            }
            .margins(.all, 0)
            cell.backgroundConfiguration = .clear()
        }
        let upToDate = UICollectionView.CellRegistration<UICollectionViewListCell, Item> {
            cell,
            _,
            _ in
            cell.contentConfiguration = UIHostingConfiguration { UpToDate() }.margins(.all, 0)
            cell.backgroundConfiguration = .clear()
        }
        return UICollectionViewDiffableDataSource(collectionView: collectionView) {
            collectionView,
            indexPath,
            item in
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
            case .checkingCatalog:
                collectionView.dequeueConfiguredReusableCell(
                    using: checkingCatalog,
                    for: indexPath,
                    item: item
                )
            }
        }
    }

    private func makeLayout() -> UICollectionViewCompositionalLayout {
        UICollectionViewCompositionalLayout { _, environment in
            let width = environment.container.effectiveContentSize.width
            let margin = CatalogViewController.sideMargin
            let columns = width >= 780 ? 2 : 1
            let item = NSCollectionLayoutItem(
                layoutSize: NSCollectionLayoutSize(
                    widthDimension: .fractionalWidth(1 / CGFloat(columns)),
                    heightDimension: .estimated(120)
                )
            )
            let group = NSCollectionLayoutGroup.horizontal(
                layoutSize: NSCollectionLayoutSize(
                    widthDimension: .fractionalWidth(1),
                    heightDimension: .estimated(120)
                ),
                repeatingSubitem: item,
                count: columns
            )
            group.interItemSpacing = .fixed(28)
            let section = NSCollectionLayoutSection(group: group)
            // One column keeps a readable width under the large title; two fill a wide screen.
            section.contentInsets = NSDirectionalEdgeInsets(
                top: 0,
                leading: margin,
                bottom: 32,
                trailing: columns == 2 ? margin : max(margin, width - margin - 680)
            )
            return section
        }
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
        let action = AppAction(
            app: app,
            localState: installer.localState,
            installability: installability,
            handoff: installer.handoff
        )
        VStack(alignment: .leading, spacing: 10) {
            HStack(spacing: 14) {
                AppIcon(artworks.artwork[app.id], side: 56)
                VStack(alignment: .leading, spacing: 2) {
                    let status = RowStatus(
                        app: app,
                        localState: installer.localState,
                        installability: installability
                    )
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

/// Every app is current.
struct UpToDate: View {
    var body: some View {
        HStack(spacing: 12) {
            Image(systemName: "questionmark.circle")
                .font(.title2)
                .foregroundStyle(Color.pkgSecondaryLabel)
            VStack(alignment: .leading, spacing: 2) {
                Text("No updates confirmed").font(.body.weight(.semibold))
                Text("No observed app on this iPhone has a known newer build.")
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
