import StoreDomain
import UIKit
import UserNotifications

/// UIKit owns the lifecycle. The delegate holds the composition root, forwards APNs
/// registration, and routes opened notifications to the window.
@main
final class AppDelegate: UIResponder, UIApplicationDelegate, UNUserNotificationCenterDelegate {
    let composition = Composition()

    func application(
        _ application: UIApplication,
        didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]?
    ) -> Bool {
        UNUserNotificationCenter.current().delegate = self
        return true
    }

    func application(
        _ application: UIApplication,
        didRegisterForRemoteNotificationsWithDeviceToken deviceToken: Data
    ) {
        composition.pushRegistrar.didRegister(deviceToken: deviceToken)
    }

    func application(
        _ application: UIApplication,
        didFailToRegisterForRemoteNotificationsWithError error: any Error
    ) {
        composition.pushRegistrar.didFailToRegister(error)
    }

    /// Opening a notification shows its app's current availability, fetched afresh, and only
    /// for the signed-in store it names.
    nonisolated func userNotificationCenter(
        _ center: UNUserNotificationCenter,
        didReceive response: UNNotificationResponse
    ) async {
        guard
            let reference = NotificationReference(
                userInfo: response.notification.request.content.userInfo
            )
        else { return }
        await MainActor.run {
            let scene = UIApplication.shared.connectedScenes.first { $0 is UIWindowScene }
            (scene?.delegate as? SceneDelegate)?.root?.open(reference)
        }
    }
}
