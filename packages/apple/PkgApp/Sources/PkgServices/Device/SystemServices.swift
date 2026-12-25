import PkgDomain
import PkgFeature
import UIKit
import UserNotifications

/// Hands URLs to iOS with `UIApplication.open`.
@MainActor
public final class ApplicationURLHandoff: URLHandoff {
    public init() {}

    public func open(_ url: URL) async -> Bool {
        await UIApplication.shared.open(url)
    }
}

/// No exact provider is available until read-only bundle enumeration succeeds on device.
@MainActor
public final class UnavailableInstalledBundleInventory: InstalledBundleInventory {
    public init() {}
    public func read() async -> InstalledBundleInventoryResult { .unavailable }
}

/// Only this build's declared schemes can establish a negative query.
@MainActor
public final class ApplicationPresenceSchemes: PresenceSchemeChecking {
    private let declared: Set<String>

    public init(bundle: Bundle = .main) {
        declared = Set(
            bundle.object(forInfoDictionaryKey: "LSApplicationQueriesSchemes") as? [String] ?? []
        )
    }

    @available(
        iOS,
        deprecated: 27,
        message: "Scheme presence uses canOpenURL until an equivalent read-only API exists."
    )
    public func check(_ scheme: String) -> PresenceSchemeResult {
        guard declared.contains(scheme), let url = URL(string: "\(scheme)://") else {
            return .undeclared
        }
        return .declared(canOpen: UIApplication.shared.canOpenURL(url))
    }

    public func open(_ url: URL) async -> Bool {
        await UIApplication.shared.open(url)
    }
}

/// Asks iOS for alert, sound and badge permission.
@MainActor
public final class UserNotificationAuthorization: NotificationAuthorizing {
    public init() {}

    public func requestAuthorization() async throws -> Bool {
        try await UNUserNotificationCenter.current().requestAuthorization(options: [
            .alert, .sound, .badge,
        ])
    }
}

/// Registers with APNs. The app delegate forwards its registration callbacks to
/// ``didRegister(deviceToken:)`` and ``didFailToRegister(_:)``.
@MainActor
public final class RemoteNotificationRegistrar: PushRegistering {
    private var waiting: [CheckedContinuation<Data, any Error>] = []

    public init() {}

    public func register() async throws -> Data {
        try await withCheckedThrowingContinuation { continuation in
            waiting.append(continuation)
            if waiting.count == 1 { UIApplication.shared.registerForRemoteNotifications() }
        }
    }

    public func didRegister(deviceToken: Data) {
        finish(.success(deviceToken))
    }

    public func didFailToRegister(_ error: any Error) {
        finish(.failure(error))
    }

    private func finish(_ result: Result<Data, any Error>) {
        let waiting = waiting
        self.waiting = []
        for continuation in waiting { continuation.resume(with: result) }
    }
}
