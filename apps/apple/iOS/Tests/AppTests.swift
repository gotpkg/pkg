import Foundation
import PkgDomain
import PkgFeature
import PkgServices
import PkgTestSupport
import PkgUIKit
import Security
import Testing
import UIKit

@testable import Pkg
@testable import PkgContent

@MainActor
@Suite("Local state is distinct from server history")
struct LocalStatePresentationTests {
    @Test("a request and a report from another device do not claim this iPhone has an update")
    func serverHistoryIsNotLocalState() {
        let app = Fixtures.app(
            caller: CallerAppState(
                lastRequest: .init(artifactID: "artifact-1", requestedAt: Fixtures.now),
                lastReport: .init(version: "1.0", build: "1", lastSeenAt: Fixtures.now),
                updateAvailable: true
            )
        )

        let status = RowStatus(app: app, installability: .installable)
        let action = AppAction(app: app, installability: .installable, handoff: .idle)
        #expect(status.text.contains("Unknown"))
        #expect(action == .install)
    }

    @Test("local numeric build comparison, not server history, chooses the install action")
    func actionsForLocalBuilds() {
        let app = Fixtures.app(
            caller: .init(
                lastRequest: nil,
                lastReport: .init(version: "1.0", build: "1", lastSeenAt: Fixtures.now),
                updateAvailable: true
            )
        )
        func local(_ version: String, _ build: String) -> LocalAppState {
            LocalAppObservation.resolve(
                app: app,
                accessibleApps: [app],
                inventory: .complete([
                    InstalledBundleCandidate(
                        bundleID: app.bundleID,
                        teamID: app.teamID,
                        version: version,
                        build: build
                    )
                ]),
                scheme: .undeclared,
                origin: Fixtures.origin(),
                launchRecordAtPresenceCheck: nil,
                launchRecordAfterPresenceCheck: nil,
                observedAt: Fixtures.now
            )
        }
        func action(_ state: LocalAppState) -> AppAction {
            AppAction(app: app, localState: state, installability: .installable, handoff: .idle)
        }

        #expect(action(local("1.1", "900")) == .update)
        #expect(action(local("1.2.0", "1800000000")) == .reinstall)
        #expect(action(local("1.3", "1")) == .install)
        #expect(action(local("not-numeric", "1")) == .install)
        #expect(action(local("1.1", "900")).title == "Update")
        #expect(action(local("1.3", "1")).title == "Install")
        let absent = LocalAppObservation.resolve(
            app: app,
            accessibleApps: [app],
            inventory: .complete([]),
            scheme: .undeclared,
            origin: Fixtures.origin(),
            launchRecordAtPresenceCheck: nil,
            launchRecordAfterPresenceCheck: nil,
            observedAt: Fixtures.now
        )
        #expect(action(absent) == .install)
        #expect(
            AppAction(
                app: app,
                localState: local("1.1", "900"),
                installability: .installable,
                handoff: .requested(artifactID: "artifact-1", at: Fixtures.now)
            ) == .requested
        )
        #expect(
            RowStatus(app: app, localState: local("1.3", "1"), installability: .installable)
                .text.localizedCaseInsensitiveContains("downgrade")
        )
    }

    @Test("a fresh local launch shows Last ran and claims no update, reinstall, or downgrade")
    func lastRanAction() {
        let scheme = "pkg-973ef3a4a5150caa8d53f5cf9ed7542dbe8e450639585efe89e82080bc8db9a2"
        let app = CatalogApp(
            id: "app-1",
            name: "Boxie",
            description: nil,
            bundleID: "dev.example.boxie",
            teamID: "ABCDE12345",
            hasArtwork: false,
            current: Fixtures.artifact(),
            caller: .init(lastRequest: nil, lastReport: nil, updateAvailable: false),
            presenceScheme: scheme,
            allReleasesHavePresenceScheme: true
        )
        func launch(_ id: String, _ version: String, _ build: String) -> LocalLaunchRecord {
            LocalLaunchRecord(
                id: id,
                origin: Fixtures.origin(),
                teamID: app.teamID,
                bundleID: app.bundleID,
                version: version,
                build: build,
                launchedAt: Fixtures.now,
                presenceScheme: scheme
            )
        }
        func ran(_ version: String, _ build: String) -> LocalAppState {
            LocalAppObservation.resolve(
                app: app,
                accessibleApps: [app],
                inventory: .unavailable,
                scheme: .declared(canOpen: true),
                origin: Fixtures.origin(),
                launchRecordAtPresenceCheck: launch("old", "1.0", "1"),
                launchRecordAfterPresenceCheck: launch("new", version, build),
                observedAt: Fixtures.now
            )
        }

        for state in [ran("1.1", "900"), ran("1.2", "1800000000"), ran("1.3", "1")] {
            let action = AppAction(
                app: app,
                localState: state,
                installability: .installable,
                handoff: .idle
            )
            let status = RowStatus(app: app, localState: state, installability: .installable)
            #expect(action == .install)
            #expect(status.text.contains("Last ran"))
            #expect(!status.text.localizedCaseInsensitiveContains("downgrade"))
            #expect(status.symbol == nil)
            #expect(PkgCopy.localState(state).contains("Last ran"))
            #expect(
                AppAction(
                    build: Fixtures.artifact(),
                    of: nil,
                    installability: .installable,
                    handoff: .idle,
                    localState: state
                ) != .reinstall
            )
        }
        let older = RowStatus(app: app, localState: ran("1.1", "900"), installability: .installable)
        #expect(older.text.contains("1.1 (900)"))
    }

    @Test("a presence-only scheme offers Open without claiming a version")
    func presenceOnlyAction() {
        let app = CatalogApp(
            id: "app-1",
            name: "Boxie",
            description: nil,
            bundleID: "dev.example.boxie",
            teamID: "ABCDE12345",
            hasArtwork: false,
            current: Fixtures.artifact(),
            caller: .init(lastRequest: nil, lastReport: nil, updateAvailable: false),
            presenceScheme: "pkg-973ef3a4a5150caa8d53f5cf9ed7542dbe8e450639585efe89e82080bc8db9a2",
            allReleasesHavePresenceScheme: true
        )
        let state = LocalAppObservation.resolve(
            app: app,
            accessibleApps: [app],
            inventory: .unavailable,
            scheme: .declared(canOpen: true),
            origin: Fixtures.origin(),
            launchRecordAtPresenceCheck: nil,
            launchRecordAfterPresenceCheck: nil,
            observedAt: Fixtures.now
        )
        #expect(state.build == .unknown)
        #expect(
            AppAction(app: app, localState: state, installability: .installable, handoff: .idle)
                == .install
        )
        #expect(
            state.openURL
                == URL(
                    string:
                        "pkg-973ef3a4a5150caa8d53f5cf9ed7542dbe8e450639585efe89e82080bc8db9a2://"
                )
        )
        #expect(
            RowStatus(app: app, localState: state, installability: .installable).text
                .contains("Installed")
        )
    }
}

@MainActor
@Suite("The app's configuration")
struct ConfigurationTests {
    @Test("the pkg-server scheme is registered for links and the OAuth callback")
    func urlScheme() throws {
        let types = try #require(
            Bundle.main.object(forInfoDictionaryKey: "CFBundleURLTypes") as? [[String: Any]]
        )
        #expect(types.flatMap { $0["CFBundleURLSchemes"] as? [String] ?? [] } == ["pkg-server"])
    }

    @Test("the bundle carries pkg's license and the third-party notices for Acknowledgements")
    func acknowledgements() {
        let text = Composition.acknowledgements()
        #expect(text.hasPrefix("MIT License"))
        #expect(text.contains("## Swift packages in the pkg iOS app"))
    }

    @Test("Acknowledgements set the notices' Markdown rather than showing its syntax")
    func renderedNotices() throws {
        let text = MarkdownText.attributed(
            "# Notices\n\nUsed by: `adler2`.\n\n```text\nPermission is hereby granted\n```\n"
        )
        let string = text.string
        #expect(!string.contains("#") && !string.contains("`"))
        let heading = try #require(text.attribute(.font, at: 0, effectiveRange: nil) as? UIFont)
        #expect(heading.fontDescriptor.symbolicTraits.contains(.traitBold))
        let code = try #require(string.range(of: "Permission")).lowerBound.utf16Offset(in: string)
        let codeFont = try #require(text.attribute(.font, at: code, effectiveRange: nil) as? UIFont)
        #expect(codeFont.fontDescriptor.symbolicTraits.contains(.traitMonoSpace))
        #expect(string.components(separatedBy: "\n").count >= 3)
    }

    @Test("apps without an icon show the blank icon iOS itself draws, at full size")
    func blankIcon() throws {
        let image = try #require(SystemBlankIcon.image)
        #expect(image.size == CGSize(width: 1024, height: 1024))
    }

    @Test("pkg's tokens stay in its private keychain group, never the shared update group")
    func keychainIsolation() throws {
        let configuration = AppConfiguration()
        let secrets = KeychainSecrets(accessGroup: configuration.privateKeychainGroup)
        let connection = Fixtures.connection(client: "app-test-\(UUID())")
        let other = Fixtures.connection("other.example", client: connection.clientInstallationID)
        defer {
            try? secrets.deleteTokens(for: connection)
            try? secrets.deleteTokens(for: other)
        }
        try secrets.save(TokenSet(accessToken: "a", refreshToken: "r"), for: connection)
        try secrets.save(TokenSet(accessToken: "b", refreshToken: "s"), for: other)
        try secrets.deleteTokens(for: other)

        #expect(try secrets.tokens(for: connection)?.accessToken == "a")
        #expect(try secrets.tokens(for: other) == nil)
        let query: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: connection.origin.description,
            kSecAttrAccessGroup as String: configuration.updatesKeychainGroup,
            kSecMatchLimit as String: kSecMatchLimitAll,
            kSecReturnAttributes as String: true,
        ]
        #expect(SecItemCopyMatching(query as CFDictionary, nil) == errSecItemNotFound)
    }

    @Test("the shared item is written to the shared group where the SDK reads it")
    func sharedItem() throws {
        let items = KeychainSharedItems(accessGroup: AppConfiguration().updatesKeychainGroup)
        defer { try? items.delete() }
        let item = SharedUpdateItem(
            origin: Fixtures.origin(),
            protocolVersion: 1,
            credential: "pkgu_test",
            expiresAt: Fixtures.now
        )
        try items.write(item)
        #expect(try items.read() == item)
        try items.delete()
        #expect(try items.read() == nil)
    }
}

/// The root controller in a window, over in-memory services and fakes.
@MainActor
struct Screen {
    let connections: MemoryConnections
    let secrets = MemorySecrets()
    let browser = FakeWebAuthentication()
    let apis = FakeAPIFactory { api in
        api.configure {
            $0.appPages[""] = Page(items: [Fixtures.app()], nextCursor: nil)
            $0.apps["app-1"] = Fixtures.app()
        }
    }
    let session: ServerSession
    let root: RootViewController
    let window: UIWindow

    init(connection: ServerConnection? = nil, signedIn: Bool = false) throws {
        connections = MemoryConnections(connection)
        if let connection, signedIn {
            try secrets.save(TokenSet(accessToken: "a", refreshToken: "r"), for: connection)
        }
        session = ServerSession(
            services: SessionServices(
                connections: connections,
                secrets: secrets,
                sharedItems: MemorySharedItems(),
                tokenEndpoint: FakeTokenEndpoint(),
                apiFactory: apis,
                now: { Fixtures.now }
            ),
            webAuthentication: browser
        )
        root = RootViewController(
            session: session,
            dependencies: RootViewController.Dependencies(
                discovery: StubDiscovery([
                    Fixtures.discovery(), Fixtures.discovery("other.example"),
                ]),
                scopeServices: SignedInScope.Services(
                    urlHandoff: FakeURLHandoff(),
                    notificationAuthorization: FakeNotificationAuthorization(),
                    pushRegistrar: FakePushRegistrar(),
                    pushEnvironment: nil,
                    pushTopic: "dev.gotpkg.pkg",
                    osVersion: NumericVersion("27.0")!,
                    imageEncoder: FakeImageEncoder(),
                    now: { Fixtures.now }
                ),
                selfUpdate: nil,
                openSystemSettings: {},
                acknowledgements: Composition.acknowledgements
            )
        )
        let scene = try #require(
            UIApplication.shared.connectedScenes.first { $0 is UIWindowScene } as? UIWindowScene
        )
        window = UIWindow(windowScene: scene)
        window.rootViewController = root
        window.makeKeyAndVisible()
    }

    func find<View: UIView>(_ identifier: String, as type: View.Type = UIView.self) -> View? {
        Self.find(identifier, in: window) as? View
            ?? root.topmostViewController.view.flatMap { Self.find(identifier, in: $0) } as? View
    }

    static func find(_ identifier: String, in view: UIView) -> UIView? {
        if view.accessibilityIdentifier == identifier { return view }
        for subview in view.subviews {
            if let found = find(identifier, in: subview) { return found }
        }
        return nil
    }
}

extension UIViewController {
    fileprivate var topmostViewController: UIViewController {
        presentedViewController?.topmostViewController ?? self
    }
}

@MainActor
@Suite("Navigation", .serialized, .timeLimit(.minutes(1)))
struct NavigationTests {
    @Test("without a connection pkg asks for a server, confirms it, and opens its sign-in")
    func connectAndSignIn() async throws {
        let screen = try Screen()
        await wait { screen.find("root.connect") != nil }
        let field = try #require(screen.find("connect.address", as: UITextField.self))
        field.text = "Server.Example/catalog"
        field.sendActions(for: .editingChanged)
        try #require(screen.find("connect.continue", as: UIButton.self)).sendActions(
            for: .primaryActionTriggered
        )

        await wait { screen.find("connect.serverHost", as: UILabel.self)?.text == "server.example" }
        #expect(
            screen.find("connect.serverOrigin", as: UILabel.self)?.text == "https://server.example"
        )
        try #require(screen.find("connect.confirm", as: UIButton.self)).sendActions(
            for: .primaryActionTriggered
        )

        await wait { screen.browser.isOpen }
        await wait { screen.find("root.signIn") != nil }
        #expect(screen.find("signIn.server", as: UILabel.self)?.text == "server.example")
        let pending = try #require(screen.secrets.storedPending)
        screen.browser.complete(with: Fixtures.callback(answering: pending))
        await wait { screen.find("root.signedIn") != nil }
        #expect(screen.find("root.signedIn") != nil)
    }

    @Test("a connection link's sheet is gone before sign-in opens its browser over pkg")
    func linkThenSignIn() async throws {
        let screen = try Screen()
        await wait { screen.find("root.connect") != nil }
        await screen.session.handle(
            URL(string: "pkg-server://connect?origin=https%3A%2F%2Fserver.example&protocol=1")!
        )
        await wait { screen.root.presentedViewController?.isBeingPresented == false }
        let sheet = try #require(screen.root.presentedViewController?.view)
        await wait {
            (Screen.find("connect.serverHost", in: sheet) as? UILabel)?.text == "server.example"
        }
        var openedOverSheet: Bool?
        screen.browser.whenOpened = {
            openedOverSheet =
                screen.root.presentedViewController != nil
                || screen.root.transitionCoordinator != nil
        }
        try #require(Screen.find("connect.confirm", in: sheet) as? UIButton).sendActions(
            for: .primaryActionTriggered
        )

        // ASWebAuthenticationSession can't present while the sheet is still leaving, and then
        // never calls back: sign-in would wait forever.
        await wait { screen.browser.isOpen }
        #expect(openedOverSheet == false)
    }

    @Test("an address pkg cannot reach is explained on the connect screen")
    func unreachable() async throws {
        let screen = try Screen()
        await wait { screen.find("connect.address") != nil }
        let field = try #require(screen.find("connect.address", as: UITextField.self))
        field.text = "http://server.example"
        field.sendActions(for: .editingChanged)
        try #require(screen.find("connect.continue", as: UIButton.self)).sendActions(
            for: .primaryActionTriggered
        )
        await wait {
            screen.find("connect.status", as: UILabel.self)?.text?.contains("https") == true
        }
        #expect(
            screen.find("connect.status", as: UILabel.self)?.text
                == "pkg connects only to servers at an https address."
        )

        field.text = "unknown.example"
        field.sendActions(for: .editingChanged)
        try #require(screen.find("connect.continue", as: UIButton.self)).sendActions(
            for: .primaryActionTriggered
        )
        await wait {
            screen.find("connect.status", as: UILabel.self)?.text
                == "pkg couldn't reach that address."
        }
        #expect(screen.find("connect.confirm", as: UIButton.self)?.superview?.isHidden == true)
    }

    @Test("signed in, the catalog lists the server's apps; signing out returns to sign-in")
    func catalogAndSignOut() async throws {
        let screen = try Screen(connection: Fixtures.connection(), signedIn: true)
        await wait { screen.find("catalog.app.app-1") != nil }
        #expect(screen.find("catalog.app.app-1") != nil)

        await screen.session.signOut()
        await wait { screen.find("root.signIn") != nil }
        #expect(screen.find("root.signedIn") == nil)
        #expect(screen.root.scope == nil)
    }

    @Test("a link for another server asks before switching")
    func switchConfirmation() async throws {
        let connection = Fixtures.connection()
        let screen = try Screen(connection: connection, signedIn: true)
        await wait { screen.find("root.signedIn") != nil }
        await screen.session.handle(
            URL(string: "pkg-server://connect?origin=https%3A%2F%2Fother.example&protocol=1")!
        )

        await wait { screen.find("connect.replacing", as: UILabel.self)?.text != nil }
        #expect(
            screen.find("connect.replacing", as: UILabel.self)?.text
                == "This signs you out of server.example on this iPhone."
        )
        #expect(screen.session.state == .signedIn(connection))
        screen.root.dismiss(animated: false)
    }

    @Test("a refused link is explained in an alert and changes nothing")
    func refusedLink() async throws {
        let screen = try Screen()
        await screen.session.handle(URL(string: "pkg-server://connect?protocol=9")!)
        await wait { screen.root.presentedViewController is UIAlertController }
        let alert = try #require(screen.root.presentedViewController as? UIAlertController)
        #expect(alert.title == "Link Not Opened")
        #expect(screen.session.state == .notConnected)
        screen.root.dismiss(animated: false)
    }
}
