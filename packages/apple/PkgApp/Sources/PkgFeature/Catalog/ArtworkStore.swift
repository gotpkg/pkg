import Foundation
import Observation
import PkgDomain

/// The catalog's app icons, fetched once per signed-in connection as rows appear. Artwork is
/// decoration: a failed fetch leaves the generic icon and is not retried until the next sign-in.
@MainActor
@Observable
public final class ArtworkStore {
    public private(set) var artwork: [String: Data] = [:]

    @ObservationIgnored private let api: any ServerAPI
    @ObservationIgnored private var requested: Set<String> = []

    public init(api: any ServerAPI) {
        self.api = api
    }

    /// Fetches `app`'s artwork unless it has none or pkg already asked.
    public func load(_ app: CatalogApp) {
        guard app.hasArtwork, requested.insert(app.id).inserted else { return }
        Task { [api, weak self] in
            guard let data = try? await api.artwork(of: app.id) else { return }
            self?.artwork[app.id] = data
        }
    }
}
