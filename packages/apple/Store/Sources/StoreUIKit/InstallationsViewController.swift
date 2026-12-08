import Configurable
import StoreContent
import StoreDomain
import StoreFeature
import UIKit

/// The builds the member's app installations reported running.
final class InstallationsViewController: UITableViewController {
    private let model: InstallationsModel
    private var rows: [ReportedInstallation] = []
    private let footer = Controls.label(
        .footnote,
        color: .secondaryLabel,
        identifier: "installations.status"
    )

    init(model: InstallationsModel) {
        self.model = model
        super.init(style: .insetGrouped)
        title = "Installations"
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) {
        fatalError("init(coder:) is not supported")
    }

    override func viewDidLoad() {
        super.viewDidLoad()
        tableView.accessibilityIdentifier = "installations.list"
        tableView.register(UITableViewCell.self, forCellReuseIdentifier: "installation")
        let model = model
        refreshControl = UIRefreshControl(
            frame: .zero,
            primaryAction: UIAction { _ in model.refresh() }
        )
        footer.textAlignment = .center
        footer.frame = CGRect(x: 0, y: 0, width: 0, height: 90)
        tableView.tableFooterView = footer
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
        if rows != model.installations {
            rows = model.installations
            tableView.reloadData()
        }
        if model.status != .loading { refreshControl?.endRefreshing() }
        footer.text =
            if case .failed(let failure) = model.status {
                StoreCopy.failure(failure)
            } else if let failure = model.deletionFailure {
                StoreCopy.failure(failure)
            } else {
                "Apps that check for updates through pkg report each build that runs. Other apps never appear here, and an entry says only that a build ran."
            }
    }

    override func tableView(_ tableView: UITableView, numberOfRowsInSection section: Int) -> Int {
        rows.count
    }

    override func tableView(
        _ tableView: UITableView,
        cellForRowAt indexPath: IndexPath
    ) -> UITableViewCell {
        let installation = rows[indexPath.row]
        let cell = tableView.dequeueReusableCell(withIdentifier: "installation", for: indexPath)
        let lastSeen = installation.lastSeenAt.formatted(.relative(presentation: .named))
        cell.contentConfiguration = UIListContentConfiguration.subtitleCell().configured {
            $0.text = installation.appName ?? installation.bundleID
            $0.secondaryText =
                "Version \(installation.version) (\(installation.build)) ran \(lastSeen)"
                + (installation.updateAvailable ? " · Update available" : "")
            $0.secondaryTextProperties.color = .secondaryLabel
        }
        return cell
    }

    override func tableView(
        _ tableView: UITableView,
        trailingSwipeActionsConfigurationForRowAt indexPath: IndexPath
    ) -> UISwipeActionsConfiguration? {
        let installation = rows[indexPath.row]
        let model = model
        let delete = UIContextualAction(style: .destructive, title: "Delete") { _, _, done in
            Task {
                await model.delete(installation)
                done(true)
            }
        }
        return UISwipeActionsConfiguration(actions: [delete])
    }
}
