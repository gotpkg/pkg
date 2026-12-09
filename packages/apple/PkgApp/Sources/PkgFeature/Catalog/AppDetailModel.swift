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
    @ObservationIgnored private let latestLoad = LatestTask<(CatalogApp, Data?)>()
    @ObservationIgnored private let latestHistory = LatestTask<Page<Artifact>>()
    @ObservationIgnored private var historyCursor: String?

    public init(
        appID: String,
        app: CatalogApp? = nil,
        api: any ServerAPI,
        urlHandoff: any URLHandoff,
        osVersion: NumericVersion,
        now: @escaping @Sendable () -> Date = { .now }
    ) {
        self.appID = appID
        self.app = app
        self.api = api
        self.urlHandoff = urlHandoff
        self.osVersion = osVersion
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

    public func refresh() {
        status = .loading
        latestLoad.run { [api, appID] in
            let app = try await api.app(appID)
            // Artwork is decoration: without it the screen shows a generic icon.
            let artwork = app.hasArtwork ? try? await api.artwork(of: appID) : nil
            return (app, artwork)
        } completion: { [weak self] result in
            self?.finishLoad(result)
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
            handoff = .requested(artifactID: artifact.id, at: now())
            refresh()
        } else {
            handoff = .failed(artifactID: artifact.id, .handlerUnavailable)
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

    private func finishLoad(_ result: Result<(CatalogApp, Data?), any Error>) {
        switch result {
        case .success(let (app, artwork)):
            self.app = app
            self.artwork = artwork
            status = .loaded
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
