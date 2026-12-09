import Foundation
import Observation
import PkgDomain

/// The notification opt-in for the signed-in connection.
@MainActor
@Observable
public final class NotificationsModel {
    public enum Status: Equatable, Sendable {
        case off
        case turningOn
        case on
        case turningOff
        /// iOS permission is denied; the person can allow it in Settings.
        case denied
        /// The server's APNs configuration cannot reach this build of pkg.
        case unsupportedByServer
        /// This build has no push environment, such as a simulator build.
        case unavailableInThisBuild
        case failed(LoadFailure)
    }

    public private(set) var status: Status

    @ObservationIgnored private let session: ServerSession
    @ObservationIgnored private let api: any ServerAPI
    @ObservationIgnored private let authorization: any NotificationAuthorizing
    @ObservationIgnored private let registrar: any PushRegistering
    @ObservationIgnored private let environment: PushEnvironment?
    @ObservationIgnored private let topic: String

    /// - Parameters:
    ///   - environment: The `aps-environment` of the running build's provisioning profile.
    ///   - topic: pkg's bundle identifier.
    public init(
        session: ServerSession,
        api: any ServerAPI,
        authorization: any NotificationAuthorizing,
        registrar: any PushRegistering,
        environment: PushEnvironment?,
        topic: String
    ) {
        self.session = session
        self.api = api
        self.authorization = authorization
        self.registrar = registrar
        self.environment = environment
        self.topic = topic
        status =
            environment == nil
            ? .unavailableInThisBuild
            : session.connection?.notificationsEnabled == true ? .on : .off
    }

    private var client: String? { session.connection?.clientInstallationID }

    /// Asks iOS for permission, registers with APNs, and subscribes the token at the server.
    public func turnOn() async {
        guard let environment, let client else { return }
        status = .turningOn
        do {
            guard try await authorization.requestAuthorization() else {
                status = .denied
                return
            }
            try await subscribe(client: client, environment: environment)
            session.setNotificationsEnabled(true)
            status = .on
        } catch ServerAPIError.problem("push.unsupported", _, _) {
            status = .unsupportedByServer
        } catch {
            status = .failed(LoadFailure(error))
        }
    }

    public func turnOff() async {
        guard let client else { return }
        status = .turningOff
        do {
            try await api.unsubscribeFromPush(client: client)
            session.forgetNotificationContentKey()
            session.setNotificationsEnabled(false)
            status = .off
        } catch {
            status = .failed(LoadFailure(error))
        }
    }

    /// Re-registers when pkg starts with notifications on, since APNs may change the token.
    public func activate() async {
        guard status == .on, let environment, let client else { return }
        do {
            try await subscribe(client: client, environment: environment)
        } catch ServerAPIError.problem("push.unsupported", _, _) {
            session.setNotificationsEnabled(false)
            status = .unsupportedByServer
        } catch {
            status = .failed(LoadFailure(error))
        }
    }

    private func subscribe(client: String, environment: PushEnvironment) async throws {
        guard let contentKey = try session.notificationContentKey() else { return }
        let token = try await registrar.register()
        try await api.subscribeToPush(
            client: client,
            token: token.map { String(format: "%02x", $0) }.joined(),
            environment: environment,
            topic: topic,
            contentKey: contentKey.key
        )
    }
}
