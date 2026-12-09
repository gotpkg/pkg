import Foundation
import PkgDomain
import PkgFeature
import PkgTestSupport
import Testing

@MainActor
@Suite("Installation handoff", .timeLimit(.minutes(1)))
struct HandoffTests {
    let api = FakeServerAPI()
    let handoff = FakeURLHandoff()
    let artifact = Fixtures.artifact()
    let grantURL = URL(
        string:
            "itms-services://?action=download-manifest&url=https://server.example/dl/t/manifest.plist"
    )!

    func model(os: String = "27.0") -> AppDetailModel {
        AppDetailModel(
            appID: "app-1",
            app: Fixtures.app(),
            api: api,
            urlHandoff: handoff,
            osVersion: NumericVersion(os)!,
            now: { Fixtures.now }
        )
    }

    func grant(expiresIn seconds: TimeInterval = 900) -> InstallationGrant {
        InstallationGrant(
            artifactID: artifact.id,
            itmsServicesURL: grantURL,
            expiresAt: Fixtures.now.addingTimeInterval(seconds)
        )
    }

    @Test("a handed-off grant is reported as requested, never as installed")
    func requested() async {
        api.configure {
            $0.grant = grant()
            $0.apps["app-1"] = Fixtures.app()
        }
        let model = model()
        await model.install(artifact)

        #expect(handoff.opened == [grantURL])
        #expect(model.handoff == .requested(artifactID: artifact.id, at: Fixtures.now))
        #expect(api.arguments(of: .requestInstallation) == [artifact.id])
    }

    @Test("when iOS refuses the URL, the handler is reported unavailable")
    func handlerUnavailable() async {
        api.configure { $0.grant = grant() }
        handoff.accepts = false
        let model = model()
        await model.install(artifact)

        #expect(model.handoff == .failed(artifactID: artifact.id, .handlerUnavailable))
    }

    @Test("an already expired grant is never handed to iOS")
    func expiredGrant() async {
        api.configure { $0.grant = grant(expiresIn: 0) }
        let model = model()
        await model.install(artifact)

        #expect(handoff.opened.isEmpty)
        #expect(model.handoff == .failed(artifactID: artifact.id, .grantExpired))
    }

    @Test("a build the server withdrew is reported unavailable and the app refreshed")
    func withdrawn() async {
        api.fail(
            .requestInstallation,
            with: .problem(code: "artifact.withdrawn", status: 410, detail: "Withdrawn")
        )
        api.configure { $0.apps["app-1"] = Fixtures.app(current: nil) }
        let model = model()
        await model.install(artifact)

        #expect(model.handoff == .failed(artifactID: artifact.id, .buildUnavailable))
        await wait { model.status == .loaded }
        #expect(model.app?.current == nil)
    }

    @Test("builds that cannot be installed are never requested")
    func notInstallable() async {
        api.configure { $0.grant = grant() }
        let model = model(os: "26.4")
        await model.install(artifact)
        await model.install(Fixtures.artifact(state: .withdrawn))
        await model.install(Fixtures.artifact(expiresAt: Fixtures.now))

        #expect(api.arguments(of: .requestInstallation).isEmpty)
        #expect(model.handoff == .idle)
        #expect(model.installability(of: artifact) == .requiresNewerOS("27.0"))
    }

    @Test("offline, the request fails without handing anything to iOS")
    func offline() async {
        api.fail(.requestInstallation, with: .offline)
        let model = model()
        await model.install(artifact)

        #expect(handoff.opened.isEmpty)
        #expect(model.handoff == .failed(artifactID: artifact.id, .offline))
    }

    @Test("an answer pkg doesn't understand fails as incompatible, not as the error's type")
    func incompatible() async {
        api.fail(.requestInstallation, with: .unexpectedResponse("a missing field"))
        let model = model()
        await model.install(artifact)

        #expect(handoff.opened.isEmpty)
        #expect(model.handoff == .failed(artifactID: artifact.id, .incompatible))
    }
}

@MainActor
@Suite("Catalog", .timeLimit(.minutes(1)))
struct CatalogTests {
    @Test("pages load in order and a failure keeps what loaded")
    func pages() async {
        let api = FakeServerAPI()
        api.configure {
            $0.appPages[""] = Page(items: [Fixtures.app(id: "a")], nextCursor: "next")
            $0.appPages["next"] = Page(items: [Fixtures.app(id: "b")], nextCursor: nil)
        }
        let model = CatalogModel(api: api)
        model.activate()
        await wait { model.status == .loaded }
        #expect(model.hasMore)

        model.loadMore()
        await wait { model.apps.count == 2 }
        #expect(model.apps.map(\.id) == ["a", "b"])
        #expect(!model.hasMore)

        api.fail(.apps, with: .offline)
        model.refresh()
        await wait { model.status == .failed(.offline) }
        #expect(model.apps.map(\.id) == ["a", "b"])

        // An answer this pkg doesn't understand, such as from a newer server, says so rather
        // than showing the error's type.
        api.fail(.apps, with: .unexpectedResponse("a missing field"))
        model.refresh()
        await wait { model.status == .failed(.incompatible) }
    }
}

@MainActor
@Suite("Notification opt-in", .timeLimit(.minutes(1)))
struct NotificationsModelTests {
    func harness() -> SessionHarness {
        SessionHarness(
            connection: Fixtures.connection(),
            tokens: TokenSet(accessToken: "a", refreshToken: "r")
        )
    }

    func model(
        _ harness: SessionHarness,
        grants: Bool = true,
        environment: PushEnvironment? = .development
    ) throws -> (NotificationsModel, FakeServerAPI) {
        let api = try #require(harness.currentAPI)
        let model = NotificationsModel(
            session: harness.session,
            api: api,
            authorization: FakeNotificationAuthorization(grants: grants),
            registrar: FakePushRegistrar(),
            environment: environment,
            topic: "dev.gotpkg.pkg"
        )
        return (model, api)
    }

    @Test(
        "turning on subscribes the hex token with the build's environment, pkg's topic and a content key kept for the connection"
    )
    func turnOn() async throws {
        let harness = harness()
        let (model, api) = try model(harness)
        await model.turnOn()

        let origin = Fixtures.connection().origin
        let key = try #require(try harness.secrets.notificationContentKey(for: origin))
        #expect(model.status == .on)
        #expect(key.key.count == 32)
        #expect(key.clientInstallationID == "client-1")
        #expect(
            api.arguments(of: .subscribeToPush) == [
                "client-1 ab01 development dev.gotpkg.pkg \(key.key.base64EncodedString())"
            ]
        )
        #expect(harness.connections.saved?.notificationsEnabled == true)

        await model.activate()
        #expect(
            api.arguments(of: .subscribeToPush).last == api.arguments(of: .subscribeToPush).first
        )
    }

    @Test("a content key left by an earlier sign-in to the server is replaced")
    func staleKey() async throws {
        let harness = harness()
        let origin = Fixtures.connection().origin
        let stale = NotificationContentKey.random(for: "an-earlier-client")
        try harness.secrets.save(stale, for: origin)
        let (model, _) = try model(harness)
        await model.turnOn()

        let key = try #require(try harness.secrets.notificationContentKey(for: origin))
        #expect(key.clientInstallationID == "client-1")
        #expect(key.key != stale.key)
    }

    @Test("turning off unsubscribes and deletes the content key")
    func turnOff() async throws {
        let harness = harness()
        let (model, api) = try model(harness)
        await model.turnOn()
        await model.turnOff()

        #expect(model.status == .off)
        #expect(api.arguments(of: .unsubscribeFromPush) == ["client-1"])
        #expect(
            try harness.secrets.notificationContentKey(for: Fixtures.connection().origin) == nil
        )
    }

    @Test("denied permission subscribes nothing")
    func denied() async throws {
        let (model, api) = try model(harness(), grants: false)
        await model.turnOn()

        #expect(model.status == .denied)
        #expect(api.arguments(of: .subscribeToPush).isEmpty)
    }

    @Test("a server that cannot reach this build is explained, and the opt-in stays off")
    func unsupported() async throws {
        let harness = harness()
        let (model, api) = try model(harness)
        api.fail(
            .subscribeToPush,
            with: .problem(code: "push.unsupported", status: 422, detail: "")
        )
        await model.turnOn()

        #expect(model.status == .unsupportedByServer)
        #expect(harness.connections.saved?.notificationsEnabled == false)
    }

    @Test("a build without a push environment cannot opt in")
    func noEnvironment() async throws {
        let (model, api) = try model(harness(), environment: nil)
        await model.turnOn()

        #expect(model.status == .unavailableInThisBuild)
        #expect(api.arguments(of: .subscribeToPush).isEmpty)
    }
}
