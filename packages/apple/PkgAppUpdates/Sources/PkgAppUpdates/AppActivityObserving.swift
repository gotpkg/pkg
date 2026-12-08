import UIKit

/// Reports whether the app is active.
///
/// The SDK does network work only while the app is active. The default, ``ApplicationActivityObserver``, follows
/// `UIApplication`; supply another observer to drive activity in tests.
@MainActor
public protocol AppActivityObserving: AnyObject {
    /// Starts reporting activity.
    ///
    /// Call `handler` with the current activity at once and again whenever it changes, until the observer is
    /// deallocated. The controller retains its observer and calls this method once.
    func observeActivity(_ handler: @escaping @MainActor (_ isActive: Bool) -> Void)
}

/// Follows `UIApplication`'s become-active and resign-active notifications.
@MainActor
public final class ApplicationActivityObserver: NSObject, AppActivityObserving {
    private var handler: (@MainActor (Bool) -> Void)?

    /// Creates an observer that has not started.
    override public init() {
        super.init()
    }

    /// Reports the current application state, then each become-active and resign-active notification.
    public func observeActivity(_ handler: @escaping @MainActor (_ isActive: Bool) -> Void) {
        self.handler = handler
        let center = NotificationCenter.default
        center.addObserver(
            self,
            selector: #selector(applicationDidBecomeActive),
            name: UIApplication.didBecomeActiveNotification,
            object: nil
        )
        center.addObserver(
            self,
            selector: #selector(applicationWillResignActive),
            name: UIApplication.willResignActiveNotification,
            object: nil
        )
        handler(UIApplication.shared.applicationState == .active)
    }

    @objc private func applicationDidBecomeActive() {
        handler?(true)
    }

    @objc private func applicationWillResignActive() {
        handler?(false)
    }
}
