import LatestTask
import Observation
import PkgDomain

/// The server's app list for one signed-in connection. It lives only as long as that connection,
/// so its contents never outlive signing out.
@MainActor
@Observable
public final class CatalogModel {
    public private(set) var apps: [CatalogApp] = []
    public private(set) var status: LoadStatus = .idle
    public private(set) var hasMore = false

    @ObservationIgnored private let api: any ServerAPI
    @ObservationIgnored private let latestLoad = LatestTask<Page<CatalogApp>>()
    @ObservationIgnored private var nextCursor: String?
    @ObservationIgnored private let didLoad: @MainActor ([CatalogApp], String?, Bool) -> Void

    public init(
        api: any ServerAPI,
        didLoad: @escaping @MainActor ([CatalogApp], String?, Bool) -> Void = { _, _, _ in }
    ) {
        self.api = api
        self.didLoad = didLoad
    }

    /// Loads the first page when the list appears, or retries a failed load.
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

    /// Reloads from the first page, superseding any running load.
    public func refresh() {
        load(after: nil)
    }

    public func loadMore() {
        guard hasMore, status == .loaded, let nextCursor else { return }
        load(after: nextCursor)
    }

    private func load(after cursor: String?) {
        status = .loading
        latestLoad.run { [api] in
            try await api.apps(after: cursor)
        } completion: { [weak self] result in
            self?.finish(result, appending: cursor != nil)
        }
    }

    private func finish(_ result: Result<Page<CatalogApp>, any Error>, appending: Bool) {
        switch result {
        case .success(let page):
            apps = appending ? apps + page.items : page.items
            nextCursor = page.nextCursor
            hasMore = page.nextCursor != nil
            status = .loaded
            didLoad(apps, nextCursor, appending)
        case .failure(let error):
            status = .failed(LoadFailure(error))
        }
    }
}
