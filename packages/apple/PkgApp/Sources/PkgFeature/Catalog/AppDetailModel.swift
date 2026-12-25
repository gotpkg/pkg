import Foundation
import LatestTask
import Observation
import PkgDomain

/// One app: its current build, its build history, and installation requests.
@MainActor
@Observable
public final class AppDetailModel {
    public let appID: String
    public private(set) var app: CatalogApp?
    public private(set) var status: LoadStatus = .idle
    public private(set) var history: [Artifact] = []
    public private(set) var historyStatus: LoadStatus = .idle
    public private(set) var handoff: HandoffState = .idle
    /// The app's PNG artwork, or `nil` without one.
    public private(set) var artwork: Data?

    @ObservationIgnored private let api: any ServerAPI
    @ObservationIgnored private let urlHandoff: any URLHandoff
    @ObservationIgnored private let osVersion: NumericVersion
    @ObservationIgnored private let now: @Sendable () -> Date
    @ObservationIgnored private let localObservations: LocalObservations?
    @ObservationIgnored private let accessibleApps: @MainActor () -> ([CatalogApp], Bool)
    @ObservationIgnored private let latestLoad = LatestTask<(CatalogApp, Data?)>()
    @ObservationIgnored private let latestHistory = LatestTask<Page<Artifact>>()
    @ObservationIgnored private var historyCursor: String?
    /// The catalog revision `app` was requested at, or `nil` for the list's entry.
    @ObservationIgnored private var appRevision: Int?
    @ObservationIgnored private var handoffObservationTask: Task<Void, Never>?

    public init(
        appID: String,
        app: CatalogApp? = nil,
        api: any ServerAPI,
        urlHandoff: any URLHandoff,
        osVersion: NumericVersion,
        localObservations: LocalObservations? = nil,
        accessibleApps: @escaping @MainActor () -> ([CatalogApp], Bool) = { ([], false) },
        now: @escaping @Sendable () -> Date = { .now }
    ) {
        self.appID = appID
        self.app = app
        self.api = api
        self.urlHandoff = urlHandoff
        self.osVersion = osVersion
        self.localObservations = localObservations
        self.accessibleApps = accessibleApps
        self.now = now
    }

    /// Fetches the app's current availability when it appears; a notification or a list row
    /// is never trusted for it.
    public func activate() {
        switch status {
        case .idle, .failed: refresh()
        case .loading, .loaded: break
        }
    }

    public func deactivate() {
        latestLoad.cancel()
        latestHistory.cancel()
        if status == .loading { status = .idle }
        if historyStatus == .loading { historyStatus = .idle }
    }

    public func refreshLocalObservation() {
        guard let app else { return }
        let (apps, complete) = observedApps(with: app)
        localObservations?.refresh(apps, catalogComplete: complete)
    }

    /// The accessible catalog with this screen's app in place of its entry, unless the catalog
    /// loaded after the app was requested and so lists a fresher one.
    private func observedApps(with app: CatalogApp) -> ([CatalogApp], Bool) {
        let (others, complete) = accessibleApps()
        let fetchedSinceCatalog =
            appRevision != nil && appRevision == localObservations?.catalogRevision
        if !fetchedSinceCatalog, others.contains(where: { $0.id == app.id }) {
            return (others, complete)
        }
        return (others.filter { $0.id != app.id } + [app], complete)
    }

    public func refresh() {
        status = .loading
        let revision = localObservations?.catalogRevision
        latestLoad.run { [api, appID] in
            let app = try await api.app(appID)
            // Artwork is decoration: without it the screen shows a generic icon.
            let artwork = app.hasArtwork ? try? await api.artwork(of: appID) : nil
            return (app, artwork)
        } completion: { [weak self] result in
            self?.finishLoad(result, requestedAt: revision)
        }
    }

    /// Loads the next page of the build history, newest first.
    public func loadHistory() {
        guard historyStatus != .loading, historyStatus != .loaded || historyCursor != nil else {
            return
        }
        let cursor = historyStatus == .loaded ? historyCursor : nil
        historyStatus = .loading
        latestHistory.run { [api, appID] in
            try await api.releases(of: appID, after: cursor)
        } completion: { [weak self] result in
            self?.finishHistory(result, appending: cursor != nil)
        }
    }

    public var hasMoreHistory: Bool { historyStatus == .loaded && historyCursor != nil }

    /// A failed fetch leaves the last app visible, but does not validate its current release.
    public var currentReleaseKnown: Bool { status == .loaded }

    public var localState: LocalAppState {
        guard let app else { return .unknown }
        return localObservations?.state(for: app) ?? .unknown
    }

    public func openApp() async -> Bool {
        guard let app else { return false }
        return await localObservations?.open(app) ?? false
    }

    public func installability(of artifact: Artifact) -> Installability {
        artifact.installability(onOS: osVersion, at: now())
    }

    /// Requests a grant for `artifact` and hands its URL to iOS. Succeeds as
    /// ``HandoffState/requested(artifactID:at:)``, never as an installation.
    public func install(_ artifact: Artifact) async {
        guard installability(of: artifact) == .installable else { return }
        if case .requestingGrant = handoff { return }
        handoff = .requestingGrant(artifactID: artifact.id)
        let grant: InstallationGrant
        do {
            grant = try await api.requestInstallation(of: artifact.id)
        } catch {
            let failure = Self.failure(error)
            handoff = .failed(artifactID: artifact.id, failure)
            if failure == .buildUnavailable { refresh() }
            return
        }
        guard grant.expiresAt > now() else {
            handoff = .failed(artifactID: artifact.id, .grantExpired)
            return
        }
        if await urlHandoff.open(grant.itmsServicesURL) {
            handoffObservationTask?.cancel()
            handoff = .requested(artifactID: artifact.id, at: now())
            refresh()
            observeAfterHandoff()
        } else {
            handoff = .failed(artifactID: artifact.id, .handlerUnavailable)
        }
    }

    private func observeAfterHandoff() {
        guard let localObservations, let app else { return }
        let prior = localObservations.state(for: app)
        let (apps, complete) = observedApps(with: app)
        handoffObservationTask = Task { [weak self] in
            for _ in 0..<6 {
                guard !Task.isCancelled, let self,
                    case .requested = self.handoff
                else { return }
                localObservations.refresh(apps, catalogComplete: complete)
                try? await Task.sleep(for: .seconds(5))
                let latest = localObservations.state(for: app)
                if latest.presence != prior.presence || latest.build != prior.build {
                    self.handoff = .idle
                    return
                }
            }
            if !Task.isCancelled { self?.handoff = .idle }
        }
    }

    private static func failure(_ error: any Error) -> HandoffFailure {
        switch error {
        case ServerAPIError.offline: .offline
        case ServerAPIError.sessionEnded: .sessionEnded
        case ServerAPIError.unexpectedResponse: .incompatible
        case let error as ServerAPIError
        where error.code == "artifact.withdrawn" || error.code == "artifact.expired"
            || error.code == "artifact.not-found":
            .buildUnavailable
        default: .failed(error.localizedDescription)
        }
    }

    private func finishLoad(
        _ result: Result<(CatalogApp, Data?), any Error>,
        requestedAt revision: Int?
    ) {
        switch result {
        case .success(let (app, artwork)):
            // The catalog loaded during the request, so its entry may be newer than this answer.
            guard revision == localObservations?.catalogRevision else {
                refresh()
                return
            }
            self.app = app
            self.artwork = artwork
            appRevision = revision
            status = .loaded
            localObservations?.adopt(app)
            refreshLocalObservation()
        case .failure(let error):
            status = .failed(LoadFailure(error))
        }
    }

    private func finishHistory(_ result: Result<Page<Artifact>, any Error>, appending: Bool) {
        switch result {
        case .success(let page):
            history = appending ? history + page.items : page.items
            historyCursor = page.nextCursor
            historyStatus = .loaded
        case .failure(let error):
            historyStatus = .failed(LoadFailure(error))
        }
    }
}
