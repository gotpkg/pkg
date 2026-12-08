import Configurable
import DesignSystem
import Layout
import StoreContent
import StoreDomain
import StoreFeature
import UIKit

/// The store's apps, with each one's current build and what the store knows about the member's
/// copy.
final class CatalogViewController: UITableViewController {
    private let scope: SignedInScope
    private let dependencies: StoreRootViewController.Dependencies
    private var model: CatalogModel { scope.catalog }
    private var rows: [CatalogApp] = []
    private let statusLabel = Controls.label(
        .footnote,
        color: .secondaryLabel,
        identifier: "catalog.status"
    )

    init(scope: SignedInScope, dependencies: StoreRootViewController.Dependencies) {
        self.scope = scope
        self.dependencies = dependencies
        super.init(style: .insetGrouped)
        title = scope.connection.storeName
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) {
        fatalError("init(coder:) is not supported")
    }

    override func viewDidLoad() {
        super.viewDidLoad()
        tableView.accessibilityIdentifier = "catalog.list"
        tableView.register(UITableViewCell.self, forCellReuseIdentifier: "app")
        let model = model
        refreshControl = UIRefreshControl(
            frame: .zero,
            primaryAction: UIAction { _ in model.refresh() }
        )
        statusLabel.textAlignment = .center
        tableView.tableFooterView = statusLabel.configure {
            $0.frame = CGRect(x: 0, y: 0, width: 0, height: 60)
        }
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
        if rows != model.apps {
            rows = model.apps
            tableView.reloadData()
        }
        if model.status != .loading { refreshControl?.endRefreshing() }
        statusLabel.text =
            switch model.status {
            case .failed(let failure): StoreCopy.failure(failure)
            case .loaded where rows.isEmpty: "The store has no apps yet."
            case .loading where rows.isEmpty: "Loading…"
            default: nil
            }
    }

    override func tableView(_ tableView: UITableView, numberOfRowsInSection section: Int) -> Int {
        rows.count
    }

    override func tableView(
        _ tableView: UITableView,
        cellForRowAt indexPath: IndexPath
    ) -> UITableViewCell {
        let app = rows[indexPath.row]
        let cell = tableView.dequeueReusableCell(withIdentifier: "app", for: indexPath)
        cell.contentConfiguration = UIListContentConfiguration.subtitleCell().configured {
            $0.text = app.name
            $0.secondaryText = Self.summary(of: app)
            $0.secondaryTextProperties.color = .secondaryLabel
            $0.image = UIImage(systemName: "app.dashed")
        }
        cell.accessoryType = .disclosureIndicator
        cell.accessibilityIdentifier = "catalog.app.\(app.id)"
        return cell
    }

    override func tableView(
        _ tableView: UITableView,
        willDisplay cell: UITableViewCell,
        forRowAt indexPath: IndexPath
    ) {
        if indexPath.row == rows.count - 1 { model.loadMore() }
    }

    override func tableView(_ tableView: UITableView, didSelectRowAt indexPath: IndexPath) {
        let app = rows[indexPath.row]
        navigationController?.pushViewController(
            AppDetailViewController(
                model: scope.appDetail(app.id, app: app),
                scope: scope,
                dependencies: dependencies
            ),
            animated: true
        )
    }

    /// The current build and the member's state, never a claim about the copy on the phone.
    private static func summary(of app: CatalogApp) -> String {
        var parts = [
            app.current.map { "Version \($0.version) (\($0.build))" } ?? "No build offered"
        ]
        if app.caller.updateAvailable {
            parts.append("Update available")
        } else if let report = app.caller.lastReport {
            parts.append("\(report.version) (\(report.build)) ran")
        } else if app.caller.lastRequest != nil {
            parts.append("Requested")
        }
        return parts.joined(separator: " · ")
    }
}
