import Foundation
import Observation
import PkgDomain
import PkgFeature
import PkgTestSupport
import PkgUIKit
import UIKit

/// The composition the gallery runs: pkg's root controller over memory stores and fakes that
/// answer with ``GalleryCatalog``'s apps.
@MainActor
final class Gallery {
    enum Scenario: String {
        /// Signed in to a server with apps, updates and reported builds.
        case signedIn
        /// No server yet: the connect screen.
        case connect
        /// A chosen server, signed out.
        case signIn
        /// No server yet, and a connection link opened from the server's website.
        case link
    }

    let root: RootViewController
    private let scenario: Scenario
    private let session: ServerSession

    init(scenario: Scenario) {
        self.scenario = scenario
        let catalog = GalleryCatalog(now: .now)
        let connection = ServerConnection(
            discovery: catalog.discovery,
            clientInstallationID: "gallery"
        )
        let secrets = MemorySecrets()
        if scenario == .signedIn {
            try? secrets.save(TokenSet(accessToken: "a", refreshToken: "r"), for: connection)
        }
        // The server's sign-in page, answered a moment after it opens, as a person would.
        let browser = FakeWebAuthentication()
        browser.whenOpened = { [weak browser] in
            Task {
                try? await Task.sleep(for: .seconds(1.2))
                guard let pending = secrets.storedPending else { return }
                browser?.complete(with: Fixtures.callback(answering: pending))
            }
        }
        session = ServerSession(
            services: SessionServices(
                connections: MemoryConnections(
                    scenario == .signedIn || scenario == .signIn ? connection : nil
                ),
                secrets: secrets,
                sharedItems: MemorySharedItems(),
                tokenEndpoint: FakeTokenEndpoint(),
                apiFactory: FakeAPIFactory { api in catalog.configure(api) }
            ),
            webAuthentication: browser
        )
        root = RootViewController(
            session: session,
            dependencies: RootViewController.Dependencies(
                discovery: StubDiscovery([catalog.discovery]),
                scopeServices: SignedInScope.Services(
                    urlHandoff: FakeURLHandoff(),
                    notificationAuthorization: FakeNotificationAuthorization(),
                    pushRegistrar: FakePushRegistrar(),
                    pushEnvironment: .production,
                    pushTopic: "dev.gotpkg.pkg",
                    osVersion: NumericVersion("27.2")!,
                    imageEncoder: FakeImageEncoder()
                ),
                selfUpdate: GallerySelfUpdate(),
                openSystemSettings: {},
                acknowledgements: {
                    ["LICENSE", "THIRD_PARTY_NOTICES.md"]
                        .compactMap { name in
                            Bundle.main.url(forResource: name, withExtension: nil)
                                .flatMap { try? String(contentsOf: $0, encoding: .utf8) }
                        }
                        .joined(separator: "\n")
                }
            )
        )
    }

    func start() {
        guard scenario == .link else { return }
        let link = URL(
            string: "pkg-server://connect?origin=https%3A%2F%2F\(GalleryCatalog.host)&protocol=1"
        )!
        Task { await session.handle(link) }
    }
}

/// pkg's own update, as the in-app updates SDK would report it.
@MainActor
@Observable
final class GallerySelfUpdate: SelfUpdating {
    private(set) var summary: SelfUpdateSummary = .upToDate

    func checkForUpdates() {
        summary = .upToDate
    }

    func installUpdate() {
        summary = .installRequested
    }
}
