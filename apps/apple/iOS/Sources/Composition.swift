import PkgDomain
import PkgFeature
import PkgServices
import PkgUIKit
import UIKit

/// The composition root: the one session and the services that outlive any screen.
@MainActor
final class Composition {
    let session: ServerSession
    let pushRegistrar = RemoteNotificationRegistrar()
    private let configuration: AppConfiguration
    private let webAuthentication: WebAuthenticationSession
    private let selfUpdate: SelfUpdate?

    init(configuration: AppConfiguration = AppConfiguration()) {
        self.configuration = configuration
        let webAuthentication = WebAuthenticationSession(anchor: Self.signInWindow)
        self.webAuthentication = webAuthentication
        session = ServerSession(
            services: SessionServices(
                connections: DefaultsConnectionStore(),
                secrets: KeychainSecrets(accessGroup: configuration.privateKeychainGroup),
                sharedItems: KeychainSharedItems(accessGroup: configuration.updatesKeychainGroup),
                tokenEndpoint: TokenEndpointService(),
                apiFactory: OpenAPIServerFactory()
            ),
            webAuthentication: webAuthentication
        )
        selfUpdate = SelfUpdate(keychainAccessGroup: configuration.updatesKeychainGroup)
    }

    /// The window sign-in presents over. Sign-in starts from a control in pkg's window, so one
    /// exists whenever this is asked.
    private static func signInWindow() -> UIWindow {
        let scenes = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }
        guard let window = scenes.lazy.compactMap(\.keyWindow).first ?? scenes.first?.windows.first
        else { preconditionFailure("sign-in started without a window") }
        return window
    }

    /// pkg's license, then the notices of the third-party software in this build. Project.swift
    /// bundles both files from the repository root.
    static func acknowledgements() -> String {
        ["LICENSE", "THIRD_PARTY_NOTICES.md"]
            .map { name in
                guard let url = Bundle.main.url(forResource: name, withExtension: nil),
                    let text = try? String(contentsOf: url, encoding: .utf8)
                else { preconditionFailure("\(name) is missing from the app bundle") }
                return text
            }
            .joined(separator: "\n")
    }

    func makeRootViewController() -> RootViewController {
        RootViewController(
            session: session,
            dependencies: RootViewController.Dependencies(
                discovery: DiscoveryService(),
                scopeServices: SignedInScope.Services(
                    urlHandoff: ApplicationURLHandoff(),
                    notificationAuthorization: UserNotificationAuthorization(),
                    pushRegistrar: pushRegistrar,
                    pushEnvironment: EmbeddedProfile.pushEnvironment(in: .main),
                    pushTopic: configuration.bundleID,
                    osVersion: configuration.osVersion,
                    imageEncoder: ImageIOProfileImageEncoder(),
                    inventory: UnavailableInstalledBundleInventory(),
                    presenceSchemes: ApplicationPresenceSchemes(),
                    launchRecords: KeychainLocalLaunchRecords(
                        accessGroup: configuration.updatesKeychainGroup
                    )
                ),
                selfUpdate: selfUpdate,
                openSystemSettings: {
                    if let url = URL(string: UIApplication.openSettingsURLString) {
                        UIApplication.shared.open(url)
                    }
                },
                acknowledgements: Self.acknowledgements
            )
        )
    }
}
