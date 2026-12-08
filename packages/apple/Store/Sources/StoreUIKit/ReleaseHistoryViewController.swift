import Configurable
import StoreContent
import StoreDomain
import StoreFeature
import UIKit

/// Every retained build of an app, newest first.
final class ReleaseHistoryViewController: UITableViewController {
    private let model: AppDetailModel
    private let origin: StoreOrigin
    private let openInSafari: @MainActor (URL) -> Void
    private var rows: [Artifact] = []

    init(
        model: AppDetailModel,
        origin: StoreOrigin,
        openInSafari: @escaping @MainActor (URL) -> Void
    ) {
        self.model = model
        self.origin = origin
        self.openInSafari = openInSafari
        super.init(style: .insetGrouped)
        title = "Build History"
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) {
        fatalError("init(coder:) is not supported")
    }

    override func viewDidLoad() {
        super.viewDidLoad()
        tableView.accessibilityIdentifier = "history.list"
        tableView.register(UITableViewCell.self, forCellReuseIdentifier: "build")
    }

    override func viewDidAppear(_ animated: Bool) {
        super.viewDidAppear(animated)
        if model.historyStatus != .loaded { model.loadHistory() }
    }

    override func updateProperties() {
        super.updateProperties()
        if rows != model.history {
            rows = model.history
            tableView.reloadData()
        }
    }

    override func tableView(
        _ tableView: UITableView,
        titleForFooterInSection section: Int
    ) -> String? {
        if case .failed(let failure) = model.historyStatus { return StoreCopy.failure(failure) }
        return "An older build may not work with data a newer build saved."
    }

    override func tableView(_ tableView: UITableView, numberOfRowsInSection section: Int) -> Int {
        rows.count
    }

    override func tableView(
        _ tableView: UITableView,
        cellForRowAt indexPath: IndexPath
    ) -> UITableViewCell {
        let artifact = rows[indexPath.row]
        let cell = tableView.dequeueReusableCell(withIdentifier: "build", for: indexPath)
        let reason = StoreCopy.installability(model.installability(of: artifact))
        cell.contentConfiguration = UIListContentConfiguration.subtitleCell().configured {
            $0.text =
                "Version \(artifact.version) (\(artifact.build))\(artifact.isCurrent ? " · Current" : "")"
            $0.secondaryText =
                reason ?? artifact.publishedAt.formatted(date: .abbreviated, time: .shortened)
            $0.secondaryTextProperties.color = reason == nil ? .secondaryLabel : .systemOrange
        }
        cell.accessoryType = .disclosureIndicator
        return cell
    }

    override func tableView(
        _ tableView: UITableView,
        willDisplay cell: UITableViewCell,
        forRowAt indexPath: IndexPath
    ) {
        if indexPath.row == rows.count - 1, model.hasMoreHistory { model.loadHistory() }
    }

    override func tableView(_ tableView: UITableView, didSelectRowAt indexPath: IndexPath) {
        navigationController?.pushViewController(
            ReleaseViewController(
                model: model,
                artifact: rows[indexPath.row],
                origin: origin,
                openInSafari: openInSafari
            ),
            animated: true
        )
    }
}
