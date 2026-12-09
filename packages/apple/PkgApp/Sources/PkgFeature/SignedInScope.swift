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
        public let now: @Sendable () -> Date

        public init(
            urlHandoff: any URLHandoff,
            notificationAuthorization: any NotificationAuthorizing,
            pushRegistrar: any PushRegistering,
            pushEnvironment: PushEnvironment?,
            pushTopic: String,
            osVersion: NumericVersion,
            imageEncoder: any ProfileImageEncoding,
            now: @escaping @Sendable () -> Date = { .now }
        ) {
            self.urlHandoff = urlHandoff
            self.notificationAuthorization = notificationAuthorization
            self.pushRegistrar = pushRegistrar
            self.pushEnvironment = pushEnvironment
            self.pushTopic = pushTopic
            self.osVersion = osVersion
            self.imageEncoder = imageEncoder
            self.now = now
        }
    }

    public let connection: ServerConnection
    public let catalog: CatalogModel
    public let artwork: ArtworkStore
    public let installations: InstallationsModel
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
        self.api = api
        self.services = services
        catalog = CatalogModel(api: api)
        artwork = ArtworkStore(api: api)
        installations = InstallationsModel(api: api)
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
            now: services.now
        )
    }
}
