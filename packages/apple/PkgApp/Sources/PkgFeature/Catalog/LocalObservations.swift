import Foundation
import Observation
import PkgDomain

/// Current-device observations belong to one signed-in connection and are never persisted.
@MainActor
@Observable
public final class LocalObservations {
    public private(set) var states: [String: LocalAppState] = [:]
    public private(set) var catalogLoadFailed = false
    /// Every accessible app once all catalog pages are known, each as most recently fetched.
    public var accessibleApps: [CatalogApp]? { catalog.map(merged) }

    private var catalog: [CatalogApp]?
    /// Apps fetched on their own since the catalog's first page, fresher than its entries.
    private var fetched: [CatalogApp] = []
    /// Advances with each catalog load, so an app requested before one may be older than its entry.
    @ObservationIgnored private(set) var catalogRevision = 0

    @ObservationIgnored private let origin: ServerOrigin
    @ObservationIgnored private let inventory: any InstalledBundleInventory
    @ObservationIgnored private let schemes: any PresenceSchemeChecking
    @ObservationIgnored private let records: any LocalLaunchRecordReading
    @ObservationIgnored private let catalogAPI: any ServerAPI
    @ObservationIgnored private let now: @Sendable () -> Date
    @ObservationIgnored private var task: Task<Void, Never>?
    @ObservationIgnored private var catalogTask: Task<Void, Never>?
    @ObservationIgnored private var baseline: [String: LocalLaunchRecord] = [:]
    @ObservationIgnored private var checkedPresence: Set<String> = []
    @ObservationIgnored private var accepted: [String: String] = [:]
    @ObservationIgnored private var generation = 0
    @ObservationIgnored private var stopped = false

    public init(
        origin: ServerOrigin,
        inventory: any InstalledBundleInventory,
        schemes: any PresenceSchemeChecking,
        records: any LocalLaunchRecordReading,
        catalogAPI: any ServerAPI,
        now: @escaping @Sendable () -> Date = { .now }
    ) {
        self.origin = origin
        self.inventory = inventory
        self.schemes = schemes
        self.records = records
        self.catalogAPI = catalogAPI
        self.now = now
    }

    public func state(for app: CatalogApp) -> LocalAppState {
        states[app.id] ?? .unknown
    }

    /// URL schemes cannot identify teams until every accessible catalog page is known.
    public func refreshCatalog(
        _ apps: [CatalogApp],
        nextCursor: String?,
        appending: Bool
    ) {
        if appending, let all = catalog, all.prefix(apps.count).elementsEqual(apps) {
            refresh(merged(all), catalogComplete: true)
            return
        }
        catalogRevision += 1
        catalogTask?.cancel()
        catalogLoadFailed = false
        if !appending { fetched = [] }
        guard let nextCursor else {
            catalog = apps
            refresh(merged(apps), catalogComplete: true)
            return
        }
        catalog = nil
        refresh(merged(apps), catalogComplete: false)
        catalogTask = Task { [weak self, catalogAPI] in
            var all = apps
            var cursor: String? = nextCursor
            var seen: Set<String> = []
            do {
                while let current = cursor, !seen.contains(current), !Task.isCancelled {
                    seen.insert(current)
                    let page = try await catalogAPI.apps(after: current)
                    all.append(contentsOf: page.items)
                    cursor = page.nextCursor
                }
                guard !Task.isCancelled, let self else { return }
                if cursor == nil {
                    // An app fetched while the later pages loaded may be older than their entry.
                    let later = Set(all[apps.count...].map(\.id))
                    catalogRevision += 1
                    fetched.removeAll { later.contains($0.id) }
                    catalog = all
                    refresh(merged(all), catalogComplete: true)
                } else {
                    catalogLoadFailed = true
                }
            } catch {
                if !Task.isCancelled { self?.catalogLoadFailed = true }
            }
        }
    }

    /// A freshly fetched app replaces its catalog entry, so later observations use its
    /// detection metadata.
    public func adopt(_ app: CatalogApp) {
        guard !stopped else { return }
        if let index = fetched.firstIndex(where: { $0.id == app.id }) {
            fetched[index] = app
        } else {
            fetched.append(app)
        }
    }

    /// `listed` with each fetched app in place of its entry, or after it when the list predates it.
    private func merged(_ listed: [CatalogApp]) -> [CatalogApp] {
        let latest = Dictionary(fetched.map { ($0.id, $0) }) { _, last in last }
        let listedIDs = Set(listed.map(\.id))
        return listed.map { latest[$0.id] ?? $0 } + fetched.filter { !listedIDs.contains($0.id) }
    }

    public func refresh(_ apps: [CatalogApp], catalogComplete: Bool) {
        guard !stopped, !apps.isEmpty else { return }
        generation += 1
        let revision = generation
        task?.cancel()
        task = Task { [weak self] in
            guard let self else { return }
            let exact = await inventory.read()
            guard !Task.isCancelled, revision == generation else { return }
            for app in apps {
                let initial =
                    catalogComplete && app.presenceScheme != nil
                    ? records.read(origin: origin, teamID: app.teamID, bundleID: app.bundleID)
                    : nil
                let scheme =
                    catalogComplete
                    ? app.presenceScheme.map(schemes.check) ?? .undeclared : .undeclared
                let recent: LocalLaunchRecord? =
                    if case .declared(canOpen: true) = scheme {
                        records.read(origin: origin, teamID: app.teamID, bundleID: app.bundleID)
                    } else {
                        nil
                    }
                let previous = states[app.id]
                let anchor = checkedPresence.contains(app.id) ? baseline[app.id] : initial
                var state = LocalAppObservation.resolve(
                    app: app,
                    accessibleApps: apps,
                    inventory: exact,
                    scheme: scheme,
                    origin: origin,
                    launchRecordAtPresenceCheck: anchor,
                    launchRecordAfterPresenceCheck: recent,
                    previous: previous,
                    observedAt: now()
                )
                if state.presence == .installed, state.build == .unknown,
                    case .declared(canOpen: true) = scheme,
                    let recent, accepted[app.id] == recent.id,
                    case .localLaunch = previous?.build
                {
                    state = LocalAppState(
                        presence: .installed,
                        build: previous!.build,
                        observedAt: state.observedAt,
                        openURL: state.openURL
                    )
                }
                if case .localLaunch = state.build, let recent { accepted[app.id] = recent.id }
                if state.openURL != nil {
                    if !checkedPresence.contains(app.id) {
                        baseline[app.id] = initial ?? recent
                    }
                    checkedPresence.insert(app.id)
                } else {
                    checkedPresence.remove(app.id)
                    baseline.removeValue(forKey: app.id)
                    accepted.removeValue(forKey: app.id)
                }
                states[app.id] = state
            }
        }
    }

    public func open(_ app: CatalogApp) async -> Bool {
        guard !stopped, let url = state(for: app).openURL else { return false }
        return await schemes.open(url)
    }

    public func stop() {
        stopped = true
        generation += 1
        task?.cancel()
        catalogTask?.cancel()
        task = nil
        catalogTask = nil
        states = [:]
        catalog = nil
        fetched = []
        catalogLoadFailed = false
        baseline = [:]
        checkedPresence = []
        accepted = [:]
    }
}
