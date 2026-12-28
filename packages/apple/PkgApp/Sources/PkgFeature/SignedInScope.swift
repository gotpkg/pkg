import Foundation
import PkgDomain

/// The models of one signed-in connection. The shell makes a scope when the session signs in and
/// drops it when the session leaves that connection, so no catalog, profile or installation data
/// outlives it.
@MainActor
public final class SignedInScope {
    /// Device services every scope shares.
    public struct Services {
        public let urlHandoff: any URLHandoff
        public let notificationAuthorization: any NotificationAuthorizing
        public let pushRegistrar: any PushRegistering
        /// The `aps-environment` of the running build, or `nil` when it has none.
        public let pushEnvironment: PushEnvironment?
        /// pkg's bundle identifier, the APNs topic.
        public let pushTopic: String
        public let osVersion: NumericVersion
        public let imageEncoder: any ProfileImageEncoding
        public let inventory: (any InstalledBundleInventory)?
        public let presenceSchemes: (any PresenceSchemeChecking)?
        public let launchRecords: (any LocalLaunchRecordReading)?
        public let now: @Sendable () -> Date

        public init(
            urlHandoff: any URLHandoff,
            notificationAuthorization: any NotificationAuthorizing,
            pushRegistrar: any PushRegistering,
            pushEnvironment: PushEnvironment?,
            pushTopic: String,
            osVersion: NumericVersion,
            imageEncoder: any ProfileImageEncoding,
            inventory: (any InstalledBundleInventory)? = nil,
            presenceSchemes: (any PresenceSchemeChecking)? = nil,
            launchRecords: (any LocalLaunchRecordReading)? = nil,
            now: @escaping @Sendable () -> Date = { .now }
        ) {
            self.urlHandoff = urlHandoff
            self.notificationAuthorization = notificationAuthorization
            self.pushRegistrar = pushRegistrar
            self.pushEnvironment = pushEnvironment
            self.pushTopic = pushTopic
            self.osVersion = osVersion
            self.imageEncoder = imageEncoder
            self.inventory = inventory
            self.presenceSchemes = presenceSchemes
            self.launchRecords = launchRecords
            self.now = now
        }
    }

    public let connection: ServerConnection
    public let osVersion: NumericVersion
    public let catalog: CatalogModel
    public let localObservations: LocalObservations?
    public let artwork: ArtworkStore
    public let profile: ProfileModel
    public let notifications: NotificationsModel

    private let api: any ServerAPI
    private let services: Services

    public init(
        session: ServerSession,
        connection: ServerConnection,
        api: any ServerAPI,
        services: Services
    ) {
        self.connection = connection
        self.osVersion = services.osVersion
        self.api = api
        self.services = services
        if let inventory = services.inventory, let schemes = services.presenceSchemes,
            let records = services.launchRecords
        {
            localObservations = LocalObservations(
                origin: connection.origin,
                inventory: inventory,
                schemes: schemes,
                records: records,
                catalogAPI: api,
                now: services.now
            )
        } else {
            localObservations = nil
        }
        let observations = localObservations
        catalog = CatalogModel(api: api) { apps, cursor, appending in
            observations?.refreshCatalog(apps, nextCursor: cursor, appending: appending)
        }
        artwork = ArtworkStore(api: api)
        profile = ProfileModel(api: api, encoder: services.imageEncoder)
        notifications = NotificationsModel(
            session: session,
            api: api,
            authorization: services.notificationAuthorization,
            registrar: services.pushRegistrar,
            environment: services.pushEnvironment,
            topic: services.pushTopic
        )
    }

    /// One app's screen. `app` shows what the list knew while the server answers afresh.
    public func appDetail(_ appID: String, app: CatalogApp? = nil) -> AppDetailModel {
        AppDetailModel(
            appID: appID,
            app: app,
            api: api,
            urlHandoff: services.urlHandoff,
            osVersion: services.osVersion,
            localObservations: localObservations,
            accessibleApps: { [catalog, localObservations] in
                if let all = localObservations?.accessibleApps { return (all, true) }
                return (catalog.apps, catalog.status == .loaded && !catalog.hasMore)
            },
            now: services.now
        )
    }
}
