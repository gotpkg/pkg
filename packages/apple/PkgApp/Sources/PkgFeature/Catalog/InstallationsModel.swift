import LatestTask
import Observation
import PkgDomain

/// The builds the member's app installations reported running. Only apps that embed
/// `PkgAppUpdates` report; a listed build ran, nothing more.
@MainActor
@Observable
public final class InstallationsModel {
    public private(set) var installations: [ReportedInstallation] = []
    public private(set) var status: LoadStatus = .idle
    /// The last deletion's failure, if it failed.
    public private(set) var deletionFailure: LoadFailure?

    @ObservationIgnored private let api: any ServerAPI
    @ObservationIgnored private let latestLoad = LatestTask<[ReportedInstallation]>()

    public init(api: any ServerAPI) {
        self.api = api
    }

    public func activate() {
        switch status {
        case .idle, .failed: refresh()
        case .loading, .loaded: break
        }
    }

    public func deactivate() {
        latestLoad.cancel()
        if status == .loading { status = .idle }
    }

    /// Loads every page.
    public func refresh() {
        status = .loading
        latestLoad.run { [api] in
            var items: [ReportedInstallation] = []
            var cursor: String?
            repeat {
                let page = try await api.installations(after: cursor)
                items += page.items
                cursor = page.nextCursor
            } while cursor != nil
            return items
        } completion: { [weak self] result in
            switch result {
            case .success(let items):
                self?.installations = items
                self?.status = .loaded
            case .failure(let error):
                self?.status = .failed(LoadFailure(error))
            }
        }
    }

    /// Deletes the server's record of one installation; the app itself is untouched.
    public func delete(_ installation: ReportedInstallation) async {
        do {
            try await api.deleteInstallation(installation.id)
            installations.removeAll { $0.id == installation.id }
            deletionFailure = nil
        } catch {
            deletionFailure = LoadFailure(error)
        }
    }
}
