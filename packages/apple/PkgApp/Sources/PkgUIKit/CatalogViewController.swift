import Configurable
import DesignSystem
import Layout
import PkgContent
import PkgDomain
import PkgFeature
import SwiftUI
import UIKit

/// The server's apps: the newest build as a featured card, then every app with its action, in
/// one column on a phone and more where there's room.
final class CatalogViewController: UIViewController, UICollectionViewDelegate {
    private enum Section: Hashable {
        case featured
        case apps
    }

    private enum Item: Hashable {
        case featured(String)
        case app(String)
    }

    private let scope: SignedInScope
    private let installers: Installers
    private var model: CatalogModel { scope.catalog }
    private var apps: [CatalogApp] = []
    private var appsByID: [String: CatalogApp] = [:]
    private var observedStates: [String: LocalAppState] = [:]
    private var lastStatus: LoadStatus = .idle
    private lazy var collectionView = UICollectionView(
        frame: .zero,
        collectionViewLayout: makeLayout()
    )
    private var dataSource: UICollectionViewDiffableDataSource<Section, Item>?
    private var configuredWidth: CGFloat = 0

    init(scope: SignedInScope, installers: Installers) {
        self.scope = scope
        self.installers = installers
        super.init(nibName: nil, bundle: nil)
        title = "Apps"
        navigationItem.subtitle = scope.connection.origin.host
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
        collectionView.accessibilityIdentifier = "catalog.list"
        view.addSubview(collectionView)
        collectionView.fill(self)
        let model = model
        collectionView.refreshControl = UIRefreshControl(
            frame: .zero,
            primaryAction: UIAction { [weak self] _ in
                model.refresh()
                self?.scope.localObservations?.refresh(
                    model.apps,
                    catalogComplete: false
                )
            }
        )
        dataSource = makeDataSource()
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
        if model.status != .loading { collectionView.refreshControl?.endRefreshing() }
        let states = scope.localObservations?.states ?? [:]
        guard apps != model.apps || states != observedStates || model.status != lastStatus else {
            return
        }
        let changed = Set(
            model.apps.filter {
                appsByID[$0.id] != $0 || observedStates[$0.id] != states[$0.id]
                    || model.status != lastStatus
            }.map(\.id)
        )
        observedStates = states
        lastStatus = model.status
        apps = model.apps
        appsByID = Dictionary(apps.map { ($0.id, $0) }) { first, _ in first }
        var snapshot = NSDiffableDataSourceSnapshot<Section, Item>()
        let featured = Self.featured(in: apps, states: states)
        if !featured.isEmpty {
            snapshot.appendSections([.featured])
            snapshot.appendItems(featured.map { .featured($0.id) })
        }
        snapshot.appendSections([.apps])
        snapshot.appendItems(apps.map { .app($0.id) })
        snapshot.reconfigureItems(
            snapshot.itemIdentifiers.filter {
                switch $0 {
                case .featured(let id), .app(let id): changed.contains(id)
                }
            }
        )
        dataSource?.apply(snapshot, animatingDifferences: false)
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

    /// The latest published builds that are not already known to be on this iPhone.
    private static func featured(
        in apps: [CatalogApp],
        states: [String: LocalAppState]
    ) -> [CatalogApp] {
        Array(
            apps.filter { app in
                guard let current = app.current else { return false }
                return states[app.id]?.updateAvailability(for: current) != .reinstall
            }
            .sorted {
                ($0.current?.publishedAt ?? .distantPast)
                    > ($1.current?.publishedAt ?? .distantPast)
            }
            .prefix(3)
        )
    }

    func collectionView(_ collectionView: UICollectionView, didSelectItemAt indexPath: IndexPath) {
        collectionView.deselectItem(at: indexPath, animated: true)
        guard let item = dataSource?.itemIdentifier(for: indexPath) else { return }
        switch item {
        case .featured(let id), .app(let id):
            guard let app = appsByID[id] else { return }
            show(app)
        }
    }

    func collectionView(
        _ collectionView: UICollectionView,
        willDisplay cell: UICollectionViewCell,
        forItemAt indexPath: IndexPath
    ) {
        if indexPath.section == collectionView.numberOfSections - 1,
            indexPath.item == collectionView.numberOfItems(inSection: indexPath.section) - 1
        {
            model.loadMore()
        }
    }

    private func show(_ app: CatalogApp) {
        navigationController?.pushViewController(
            AppDetailViewController(model: scope.appDetail(app.id, app: app), scope: scope),
            animated: true
        )
    }

    private func install(_ id: String) {
        guard let app = appsByID[id] else { return }
        installers.install(app, from: self)
    }

    private func openApp(_ id: String) {
        guard let app = appsByID[id] else { return }
        let installer = installers.model(for: app)
        Task { [weak self] in
            guard !(await installer.openApp()), let self else { return }
            let alert = Controls.alert(
                title: "Couldn't Open \(app.name)",
                message: "This iPhone couldn't open the app. Refresh its status and try again."
            ) {}
            self.topmostPresented.present(alert, animated: true)
        }
    }

    private func makeDataSource() -> UICollectionViewDiffableDataSource<Section, Item> {
        let featured = UICollectionView.CellRegistration<UICollectionViewCell, String> {
            [weak self] cell, _, id in
            guard let self, let app = appsByID[id] else { return }
            let installer = installers.model(for: app)
            cell.contentConfiguration = UIHostingConfiguration {
                FeaturedRow(
                    app: app,
                    artworks: self.scope.artwork,
                    installer: installer,
                    releaseKnown: self.model.status == .loaded
                ) {
                    [weak self] in self?.install(id)
                }
            }
            .margins(.all, 0)
            cell.accessibilityIdentifier = "catalog.featured.\(id)"
        }
        let row = UICollectionView.CellRegistration<UICollectionViewCell, String> {
            [weak self] cell, indexPath, id in
            guard let self, let app = appsByID[id] else { return }
            let installer = installers.model(for: app)
            let columns = Self.columns(for: collectionView.bounds.width)
            let lastRow = (apps.count - 1) / columns
            cell.contentConfiguration = UIHostingConfiguration {
                CatalogAppRow(
                    app: app,
                    artworks: self.scope.artwork,
                    installer: installer,
                    releaseKnown: self.model.status == .loaded,
                    showsSeparator: indexPath.item / columns < lastRow,
                    open: { [weak self] in self?.openApp(id) }
                ) { [weak self] in self?.install(id) }
            }
            .margins(.all, 0)
            cell.accessibilityIdentifier = "catalog.app.\(id)"
        }
        let header = UICollectionView.SupplementaryRegistration<UICollectionViewListCell>(
            elementKind: UICollectionView.elementKindSectionHeader
        ) { cell, _, _ in
            cell.contentConfiguration = UIHostingConfiguration {
                SectionTitle("All Apps").frame(maxWidth: .infinity, alignment: .leading)
            }
            .margins(.horizontal, 0)
            .margins(.vertical, 6)
            cell.backgroundConfiguration = .clear()
        }
        let model = model
        let footer = UICollectionView.SupplementaryRegistration<UICollectionViewListCell>(
            elementKind: UICollectionView.elementKindSectionFooter
        ) { cell, _, _ in
            cell.contentConfiguration = UIHostingConfiguration { CatalogStatus(model: model) }
                .margins(.all, 0)
            cell.backgroundConfiguration = .clear()
        }
        let dataSource = UICollectionViewDiffableDataSource<Section, Item>(
            collectionView: collectionView
        ) { collectionView, indexPath, item in
            switch item {
            case .featured(let id):
                collectionView.dequeueConfiguredReusableCell(
                    using: featured,
                    for: indexPath,
                    item: id
                )
            case .app(let id):
                collectionView.dequeueConfiguredReusableCell(using: row, for: indexPath, item: id)
            }
        }
        dataSource.supplementaryViewProvider = { collectionView, kind, indexPath in
            kind == UICollectionView.elementKindSectionHeader
                ? collectionView.dequeueConfiguredReusableSupplementary(
                    using: header,
                    for: indexPath
                )
                : collectionView.dequeueConfiguredReusableSupplementary(
                    using: footer,
                    for: indexPath
                )
        }
        return dataSource
    }

    private static func columns(for width: CGFloat) -> Int {
        width >= 1000 ? 3 : width >= 620 ? 2 : 1
    }

    private func makeLayout() -> UICollectionViewCompositionalLayout {
        UICollectionViewCompositionalLayout { [weak self] index, environment in
            let width = environment.container.effectiveContentSize.width
            guard let snapshot = self?.dataSource?.snapshot(),
                snapshot.sectionIdentifiers[safe: index] == .featured
            else { return Self.appsSection(width: width) }
            return Self.featuredSection(
                width: width,
                count: snapshot.numberOfItems(inSection: .featured)
            )
        }
    }

    /// The newest builds as a shelf of cards: one and a peek of the next on a phone, two side by
    /// side where there's room.
    private static func featuredSection(width: CGFloat, count: Int) -> NSCollectionLayoutSection {
        let inset = sideMargin
        let spacing: CGFloat = 14
        let available = width - 2 * inset
        let cardWidth: CGFloat =
            if count == 1 {
                available
            } else if width >= 620 {
                (available - spacing) / 2
            } else {
                available - 44
            }
        let item = NSCollectionLayoutItem(
            layoutSize: NSCollectionLayoutSize(
                widthDimension: .fractionalWidth(1),
                heightDimension: .absolute(300)
            )
        )
        let group = NSCollectionLayoutGroup.horizontal(
            layoutSize: NSCollectionLayoutSize(
                widthDimension: .absolute(cardWidth),
                heightDimension: .absolute(300)
            ),
            subitems: [item]
        )
        let section = NSCollectionLayoutSection(group: group)
        section.interGroupSpacing = spacing
        section.orthogonalScrollingBehavior = count == 1 ? .none : .groupPaging
        section.contentInsets = NSDirectionalEdgeInsets(
            top: 6,
            leading: inset,
            bottom: 28,
            trailing: inset
        )
        return section
    }

    private static func appsSection(width: CGFloat) -> NSCollectionLayoutSection {
        let columns = Self.columns(for: width)
        let item = NSCollectionLayoutItem(
            layoutSize: NSCollectionLayoutSize(
                widthDimension: .fractionalWidth(1 / CGFloat(columns)),
                heightDimension: .estimated(90)
            )
        )
        let group = NSCollectionLayoutGroup.horizontal(
            layoutSize: NSCollectionLayoutSize(
                widthDimension: .fractionalWidth(1),
                heightDimension: .estimated(90)
            ),
            repeatingSubitem: item,
            count: columns
        )
        group.interItemSpacing = .fixed(columns > 1 ? 28 : 0)
        let section = NSCollectionLayoutSection(group: group)
        let inset = sideMargin
        section.contentInsets = NSDirectionalEdgeInsets(
            top: 0,
            leading: inset,
            bottom: 24,
            trailing: inset
        )
        let header = NSCollectionLayoutBoundarySupplementaryItem(
            layoutSize: NSCollectionLayoutSize(
                widthDimension: .fractionalWidth(1),
                heightDimension: .estimated(40)
            ),
            elementKind: UICollectionView.elementKindSectionHeader,
            alignment: .top
        )
        let footer = NSCollectionLayoutBoundarySupplementaryItem(
            layoutSize: NSCollectionLayoutSize(
                widthDimension: .fractionalWidth(1),
                heightDimension: .estimated(44)
            ),
            elementKind: UICollectionView.elementKindSectionFooter,
            alignment: .bottom
        )
        section.boundarySupplementaryItems = [header, footer]
        return section
    }

    /// The side margin of every list, matching the navigation bar's large title.
    static let sideMargin: CGFloat = 20
}

/// A catalog row that follows its artwork and its installation request.
struct CatalogAppRow: View {
    let app: CatalogApp
    let artworks: ArtworkStore
    let installer: AppDetailModel
    let releaseKnown: Bool
    let showsSeparator: Bool
    let open: () -> Void
    let install: () -> Void

    var body: some View {
        let installability = releaseKnown ? app.current.map(installer.installability(of:)) : nil
        let state = installer.localState
        AppRow(
            app: app,
            artwork: artworks.artwork[app.id],
            action: AppAction(
                app: app,
                localState: state,
                installability: installability,
                handoff: installer.handoff
            ),
            installability: installability,
            localState: state,
            currentReleaseKnown: releaseKnown,
            showsSeparator: showsSeparator,
            perform: install,
            open: open
        )
        .onAppear { artworks.load(app) }
    }
}

/// The featured card, following its artwork and its installation request.
struct FeaturedRow: View {
    let app: CatalogApp
    let artworks: ArtworkStore
    let installer: AppDetailModel
    let releaseKnown: Bool
    let install: () -> Void

    var body: some View {
        let installability = releaseKnown ? app.current.map(installer.installability(of:)) : nil
        FeaturedBuildCard(
            app: app,
            artwork: artworks.artwork[app.id],
            action: AppAction(
                app: app,
                localState: installer.localState,
                installability: installability,
                handoff: installer.handoff
            ),
            perform: install
        )
        .onAppear { artworks.load(app) }
    }
}

/// Loading, empty or failed, under the list.
struct CatalogStatus: View {
    let model: CatalogModel

    var body: some View {
        Group {
            switch model.status {
            case .failed(let failure):
                Text(PkgCopy.failure(failure)).foregroundStyle(Color.pkgDanger)
            case .loaded where model.apps.isEmpty:
                Text("The server has no apps yet.").foregroundStyle(Color.pkgSecondaryLabel)
            case .loading where model.apps.isEmpty:
                ProgressView()
            default:
                Color.clear.frame(height: 1)
            }
        }
        .font(.footnote)
        .multilineTextAlignment(.center)
        .frame(maxWidth: .infinity)
        .padding(.vertical, 12)
        .accessibilityIdentifier("catalog.status")
    }
}

extension Array {
    subscript(safe index: Int) -> Element? {
        indices.contains(index) ? self[index] : nil
    }
}
