import Foundation
import Observation
import PkgDomain

/// Current-device observations belong to one signed-in connection and are never persisted.
@MainActor
@Observable
public final class LocalObservations {
    public private(set) var states: [String: LocalAppState] = [:]
    public private(set) var accessibleApps: [CatalogApp]?
    public private(set) var catalogLoadFailed = false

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
        if appending, let all = accessibleApps, all.prefix(apps.count).elementsEqual(apps) {
            refresh(all, catalogComplete: true)
            return
        }
        catalogTask?.cancel()
        catalogLoadFailed = false
        guard let nextCursor else {
            accessibleApps = apps
            refresh(apps, catalogComplete: true)
            return
        }
        accessibleApps = nil
        refresh(apps, catalogComplete: false)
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
                guard !Task.isCancelled else { return }
                if cursor == nil {
                    self?.accessibleApps = all
                    self?.refresh(all, catalogComplete: true)
                } else {
                    self?.catalogLoadFailed = true
                }
            } catch {
                if !Task.isCancelled { self?.catalogLoadFailed = true }
            }
        }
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
        accessibleApps = nil
        catalogLoadFailed = false
        baseline = [:]
        checkedPresence = []
        accepted = [:]
    }
}
