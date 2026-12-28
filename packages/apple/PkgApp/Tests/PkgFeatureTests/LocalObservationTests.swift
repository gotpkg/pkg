import Foundation
import PkgDomain
import PkgFeature
import PkgTestSupport
import Synchronization
import Testing

@MainActor
@Suite("Current-device observations")
struct LocalObservationTests {
    let origin = Fixtures.origin()
    let scheme = "pkg-973ef3a4a5150caa8d53f5cf9ed7542dbe8e450639585efe89e82080bc8db9a2"

    func app(
        team: String = "ABCDE12345",
        bundle: String = "dev.example.boxie",
        scheme: String? = nil,
        allReleasesCapable: Bool = false,
        artifactID: String = "artifact-1",
        hasArtwork: Bool = false,
        caller: CallerAppState = .init(lastRequest: nil, lastReport: nil, updateAvailable: false)
    ) -> CatalogApp {
        CatalogApp(
            id: team,
            name: "Boxie",
            description: nil,
            bundleID: bundle,
            teamID: team,
            hasArtwork: hasArtwork,
            current: Fixtures.artifact(id: artifactID),
            caller: caller,
            audience: nil,
            presenceScheme: scheme,
            allReleasesHavePresenceScheme: allReleasesCapable
        )
    }

    func candidate(
        team: String? = "ABCDE12345",
        bundle: String = "dev.example.boxie",
        version: String? = "1.1",
        build: String? = "42"
    ) -> InstalledBundleCandidate {
        InstalledBundleCandidate(bundleID: bundle, teamID: team, version: version, build: build)
    }

    func observe(
        _ app: CatalogApp,
        inventory: InstalledBundleInventoryResult = .unavailable,
        schemeResult: PresenceSchemeResult = .undeclared,
        catalog: [CatalogApp]? = nil,
        baseline: LocalLaunchRecord? = nil,
        latest: LocalLaunchRecord? = nil,
        previous: LocalAppState? = nil,
        observedAt: Date = Fixtures.now
    ) -> LocalAppState {
        LocalAppObservation.resolve(
            app: app,
            accessibleApps: catalog ?? [app],
            inventory: inventory,
            scheme: schemeResult,
            origin: origin,
            launchRecordAtPresenceCheck: baseline,
            launchRecordAfterPresenceCheck: latest,
            previous: previous,
            observedAt: observedAt
        )
    }

    func launch(
        id: String,
        origin: ServerOrigin? = nil,
        team: String = "ABCDE12345",
        version: String = "1.1",
        build: String = "42"
    ) -> LocalLaunchRecord {
        LocalLaunchRecord(
            id: id,
            origin: origin ?? self.origin,
            teamID: team,
            bundleID: "dev.example.boxie",
            version: version,
            build: build,
            launchedAt: Fixtures.now,
            presenceScheme: scheme
        )
    }

    @Test("a freshly fetched app replaces its stale catalog entry for observation")
    func detailObservesFetchedApp() async {
        let listed = app(scheme: scheme, allReleasesCapable: true)
        let fetched = app()
        let api = FakeServerAPI()
        api.configure { $0.apps[fetched.id] = fetched }
        let observations = LocalObservations(
            origin: origin,
            inventory: FixedInventory(.unavailable),
            schemes: FixedSchemes(canOpen: false),
            records: NoLaunchRecords(),
            catalogAPI: api,
            now: { Fixtures.now }
        )
        let model = AppDetailModel(
            appID: fetched.id,
            app: listed,
            api: api,
            urlHandoff: FakeURLHandoff(),
            osVersion: NumericVersion("27.0")!,
            localObservations: observations,
            accessibleApps: { ([listed], true) },
            now: { Fixtures.now }
        )
        model.refresh()
        await wait { model.currentReleaseKnown && observations.states[fetched.id] != nil }

        #expect(model.app == fetched)
        #expect(observations.states[fetched.id]?.presence == .unknown)
    }

    @Test("a detail screen's fetched app stays the observed entry for later activations")
    func activationObservesFetchedApp() async {
        let listed = app()
        let fetched = app(scheme: scheme, allReleasesCapable: true)
        let api = FakeServerAPI()
        api.configure { $0.apps[fetched.id] = fetched }
        let schemes = FixedSchemes(canOpen: true)
        let observations = LocalObservations(
            origin: origin,
            inventory: FixedInventory(.unavailable),
            schemes: schemes,
            records: NoLaunchRecords(),
            catalogAPI: api,
            now: { Fixtures.now }
        )
        observations.refreshCatalog([listed], nextCursor: nil, appending: false)
        let model = AppDetailModel(
            appID: fetched.id,
            app: listed,
            api: api,
            urlHandoff: FakeURLHandoff(),
            osVersion: NumericVersion("27.0")!,
            localObservations: observations,
            accessibleApps: {
                (observations.accessibleApps ?? [], observations.accessibleApps != nil)
            },
            now: { Fixtures.now }
        )
        model.refresh()
        await wait { observations.state(for: fetched).presence == .installed }
        #expect(observations.state(for: fetched).presence == .installed)

        // Deleted while pkg was in the background; activation re-observes the accessible catalog.
        schemes.canOpen = false
        let all = observations.accessibleApps
        observations.refresh(all ?? [], catalogComplete: all != nil)
        await wait { observations.state(for: fetched).presence != .installed }

        #expect(observations.state(for: fetched).presence == .notInstalled)
        #expect(observations.state(for: fetched).openURL == nil)
    }

    @Test("a detail answer requested before a newer catalog load never replaces the catalog's app")
    func detailAnswerOlderThanCatalog() async {
        let v2 = app(scheme: scheme, allReleasesCapable: true, hasArtwork: true)
        let v3 = app(artifactID: "artifact-3", hasArtwork: true)
        let hold = Hold()
        let api = FakeServerAPI()
        api.configure {
            $0.apps[v2.id] = v2
            $0.artworks[v2.id] = Data([0x89])
            $0.holds[.artwork] = { await hold.wait() }
        }
        let inventory = CountingInventory()
        let observations = LocalObservations(
            origin: origin,
            inventory: inventory,
            schemes: FixedSchemes(canOpen: false),
            records: NoLaunchRecords(),
            catalogAPI: api,
            now: { Fixtures.now }
        )
        observations.refreshCatalog([v2], nextCursor: nil, appending: false)
        await wait { observations.state(for: v2).presence == .notInstalled }
        let model = AppDetailModel(
            appID: v2.id,
            app: v2,
            api: api,
            urlHandoff: FakeURLHandoff(),
            osVersion: NumericVersion("27.0")!,
            localObservations: observations,
            accessibleApps: {
                (observations.accessibleApps ?? [], observations.accessibleApps != nil)
            },
            now: { Fixtures.now }
        )
        model.refresh()
        await wait { hold.entered }

        // The server publishes scheme-less V3, which is installed, and the catalog loads it
        // while the detail request still waits for V2's artwork.
        api.configure { $0.apps[v3.id] = v3 }
        observations.refreshCatalog([v3], nextCursor: nil, appending: false)
        await wait { observations.state(for: v3).presence == .unknown }
        let reads = inventory.reads
        hold.release()
        await wait { model.currentReleaseKnown && inventory.reads > reads }

        #expect(model.app == v3)
        #expect(observations.accessibleApps == [v3])
        #expect(observations.state(for: v3).presence == .unknown)
        #expect(model.localState.presence == .unknown)
    }

    @Test("a detail answer requested before a later catalog page arrives never replaces its app")
    func detailAnswerOlderThanLaterPage() async {
        let other = app(team: "OTHERTEAM", bundle: "dev.example.other")
        let v2 = app(scheme: scheme, allReleasesCapable: true, hasArtwork: true)
        let v3 = app(artifactID: "artifact-3", hasArtwork: true)
        let pageHold = Hold()
        let artworkHold = Hold()
        let api = FakeServerAPI()
        api.configure {
            $0.apps[v2.id] = v2
            $0.artworks[v2.id] = Data([0x89])
            $0.appPages["p2"] = Page(items: [v3], nextCursor: nil)
            $0.holds[.apps] = { await pageHold.wait() }
            $0.holds[.artwork] = { await artworkHold.wait() }
        }
        let inventory = CountingInventory()
        let observations = LocalObservations(
            origin: origin,
            inventory: inventory,
            schemes: FixedSchemes(canOpen: false),
            records: NoLaunchRecords(),
            catalogAPI: api,
            now: { Fixtures.now }
        )
        observations.refreshCatalog([other], nextCursor: "p2", appending: false)
        await wait { pageHold.entered }

        // Opened from a notification while the page listing it is still loading.
        let model = AppDetailModel(
            appID: v2.id,
            api: api,
            urlHandoff: FakeURLHandoff(),
            osVersion: NumericVersion("27.0")!,
            localObservations: observations,
            accessibleApps: {
                (observations.accessibleApps ?? [other], observations.accessibleApps != nil)
            },
            now: { Fixtures.now }
        )
        model.refresh()
        await wait { artworkHold.entered }

        // The server publishes scheme-less V3, which is installed, before the page is answered.
        api.configure { $0.apps[v3.id] = v3 }
        var reads = inventory.reads
        pageHold.release()
        await wait { observations.accessibleApps != nil && inventory.reads > reads }
        reads = inventory.reads
        artworkHold.release()
        await wait { model.currentReleaseKnown && inventory.reads > reads }

        #expect(model.app == v3)
        #expect(observations.accessibleApps == [other, v3])
        #expect(observations.state(for: v3).presence == .unknown)
        #expect(model.localState.presence == .unknown)
    }

    @Test("a detail answer adopted before a later catalog page arrives yields to the page's entry")
    func adoptedDetailOlderThanLaterPage() async {
        let other = app(team: "OTHERTEAM", bundle: "dev.example.other")
        let v2 = app(scheme: scheme, allReleasesCapable: true)
        let v3 = app(artifactID: "artifact-3")
        let pageHold = Hold()
        let api = FakeServerAPI()
        api.configure {
            $0.apps[v2.id] = v2
            $0.appPages["p2"] = Page(items: [v3], nextCursor: nil)
            $0.holds[.apps] = { await pageHold.wait() }
        }
        let inventory = CountingInventory()
        let observations = LocalObservations(
            origin: origin,
            inventory: inventory,
            schemes: FixedSchemes(canOpen: false),
            records: NoLaunchRecords(),
            catalogAPI: api,
            now: { Fixtures.now }
        )
        observations.refreshCatalog([other], nextCursor: "p2", appending: false)
        await wait { pageHold.entered }
        let model = AppDetailModel(
            appID: v2.id,
            api: api,
            urlHandoff: FakeURLHandoff(),
            osVersion: NumericVersion("27.0")!,
            localObservations: observations,
            accessibleApps: {
                (observations.accessibleApps ?? [other], observations.accessibleApps != nil)
            },
            now: { Fixtures.now }
        )
        var reads = inventory.reads
        model.refresh()
        await wait { model.currentReleaseKnown && inventory.reads > reads }

        // The server publishes scheme-less V3, which is installed, before page 2 is answered.
        api.configure { $0.apps[v3.id] = v3 }
        reads = inventory.reads
        pageHold.release()
        await wait { observations.accessibleApps != nil && inventory.reads > reads }

        #expect(observations.accessibleApps == [other, v3])
        #expect(observations.state(for: v3).presence == .unknown)
        #expect(model.localState.presence == .unknown)

        reads = inventory.reads
        model.refreshLocalObservation()
        await wait { inventory.reads > reads }

        #expect(observations.state(for: v3).presence == .unknown)
        #expect(model.localState.presence == .unknown)
    }

    @Test("a detail answer newer than its first-page entry survives a later page without it")
    func detailAnswerNewerThanFirstPage() async {
        let v2 = app(scheme: scheme, allReleasesCapable: true)
        let v3 = app(artifactID: "artifact-3")
        let other = app(team: "OTHERTEAM", bundle: "dev.example.other")
        let pageHold = Hold()
        let api = FakeServerAPI()
        api.configure {
            $0.apps[v3.id] = v3
            $0.appPages["p2"] = Page(items: [other], nextCursor: nil)
            $0.holds[.apps] = { await pageHold.wait() }
        }
        let inventory = CountingInventory()
        let observations = LocalObservations(
            origin: origin,
            inventory: inventory,
            schemes: FixedSchemes(canOpen: false),
            records: NoLaunchRecords(),
            catalogAPI: api,
            now: { Fixtures.now }
        )
        observations.refreshCatalog([v2], nextCursor: "p2", appending: false)
        await wait { pageHold.entered }
        let model = AppDetailModel(
            appID: v2.id,
            app: v2,
            api: api,
            urlHandoff: FakeURLHandoff(),
            osVersion: NumericVersion("27.0")!,
            localObservations: observations,
            accessibleApps: {
                (observations.accessibleApps ?? [v2], observations.accessibleApps != nil)
            },
            now: { Fixtures.now }
        )
        var reads = inventory.reads
        model.refresh()
        await wait { model.currentReleaseKnown && inventory.reads > reads }

        reads = inventory.reads
        pageHold.release()
        await wait { observations.accessibleApps != nil && inventory.reads > reads }

        #expect(model.app == v3)
        #expect(observations.accessibleApps == [v3, other])
        #expect(observations.state(for: v3).presence == .unknown)
        #expect(model.localState.presence == .unknown)

        reads = inventory.reads
        model.refreshLocalObservation()
        await wait { inventory.reads > reads }

        #expect(observations.state(for: v3).presence == .unknown)
        #expect(model.localState.presence == .unknown)
    }

    @Test("a detail screen's app older than the catalog does not decide its observation")
    func detailAppOlderThanCatalog() async {
        let v2 = app(scheme: scheme, allReleasesCapable: true)
        let v3 = app(artifactID: "artifact-3")
        let api = FakeServerAPI()
        api.configure { $0.apps[v2.id] = v2 }
        let inventory = CountingInventory()
        let observations = LocalObservations(
            origin: origin,
            inventory: inventory,
            schemes: FixedSchemes(canOpen: false),
            records: NoLaunchRecords(),
            catalogAPI: api,
            now: { Fixtures.now }
        )
        observations.refreshCatalog([v2], nextCursor: nil, appending: false)
        let model = AppDetailModel(
            appID: v2.id,
            app: v2,
            api: api,
            urlHandoff: FakeURLHandoff(),
            osVersion: NumericVersion("27.0")!,
            localObservations: observations,
            accessibleApps: {
                (observations.accessibleApps ?? [], observations.accessibleApps != nil)
            },
            now: { Fixtures.now }
        )
        model.refresh()
        await wait { model.currentReleaseKnown && model.localState.presence == .notInstalled }

        observations.refreshCatalog([v3], nextCursor: nil, appending: false)
        await wait { observations.state(for: v3).presence == .unknown }
        let reads = inventory.reads
        model.refreshLocalObservation()
        await wait { inventory.reads > reads }

        #expect(observations.state(for: v3).presence == .unknown)
        #expect(model.localState.presence == .unknown)
    }

    @Test("complete exact inventory identifies the current build, including a non-SDK app")
    func exactMatch() {
        let state = observe(app(), inventory: .complete([candidate()]))
        #expect(state.presence == .installed)
        #expect(state.build == .exact(version: "1.1", build: "42"))
        #expect(state.observedAt == Fixtures.now)
    }

    @Test("a different-team copy does not become this app's installed build")
    func differentTeam() {
        let state = observe(app(), inventory: .complete([candidate(team: "OTHERTEAM")]))
        #expect(state.presence == .notInstalled)
        #expect(state.build == .unknown)
    }

    @Test("a complete inventory with no matching bundle establishes absence")
    func completeAbsence() {
        let state = observe(app(), inventory: .complete([]))
        #expect(state.presence == .notInstalled)
    }

    @Test("complete inventory absence outranks a positive scheme another bundle can answer")
    func completeAbsenceOutranksScheme() {
        for inventory in [
            InstalledBundleInventoryResult.complete([]),
            .complete([candidate(bundle: "dev.example.spoofer")]),
        ] {
            let state = observe(
                app(scheme: scheme),
                inventory: inventory,
                schemeResult: .declared(canOpen: true)
            )
            #expect(state.presence == .notInstalled)
            #expect(state.build == .unknown)
            #expect(state.openURL == nil)
        }
    }

    @Test("an incomplete read or unresolved matching profile never establishes absence")
    func unresolvedCandidate() {
        #expect(observe(app(), inventory: .incomplete([])).presence == .unknown)
        #expect(
            observe(
                app(scheme: scheme, allReleasesCapable: true),
                inventory: .complete([candidate(team: nil)]),
                schemeResult: .declared(canOpen: false)
            ).presence == .unknown
        )
        #expect(
            observe(app(), inventory: .complete([candidate(version: nil)])).presence == .unknown
        )
        #expect(
            observe(app(), inventory: .complete([candidate(), candidate()])).presence == .unknown
        )
        let fallback = observe(
            app(scheme: scheme),
            inventory: .incomplete([candidate(team: nil)]),
            schemeResult: .declared(canOpen: true)
        )
        #expect(fallback.presence == .installed)
        #expect(fallback.build == .unknown)
    }

    @Test("a scheme cannot identify which team owns a shared bundle ID")
    func duplicateBundleAcrossTeams() {
        let first = app(scheme: scheme, allReleasesCapable: true)
        let second = app(team: "OTHERTEAM", scheme: scheme, allReleasesCapable: true)
        let catalog = [first, second]
        #expect(
            observe(first, schemeResult: .declared(canOpen: true), catalog: catalog).presence
                == .unknown
        )
        #expect(
            observe(second, schemeResult: .declared(canOpen: false), catalog: catalog).presence
                == .unknown
        )
        #expect(
            observe(
                second,
                inventory: .complete([candidate(team: "OTHERTEAM")]),
                schemeResult: .declared(canOpen: true),
                catalog: catalog
            ).build == .exact(version: "1.1", build: "42")
        )
    }

    @Test("positive scheme detects presence but does not invent build or team evidence")
    func positiveScheme() {
        let state = observe(app(scheme: scheme), schemeResult: .declared(canOpen: true))
        #expect(state.presence == .installed)
        #expect(state.build == .unknown)
        #expect(state.openURL == URL(string: "\(scheme)://"))
        #expect(state.updateAvailability(for: Fixtures.artifact()) == .unknown)
    }

    @Test("a positive scheme cannot override a complete inventory's different-team copy")
    func positiveSchemeDifferentTeam() {
        let state = observe(
            app(scheme: scheme),
            inventory: .complete([candidate(team: "OTHERTEAM")]),
            schemeResult: .declared(canOpen: true)
        )
        #expect(state.presence == .notInstalled)
        #expect(state.build == .unknown)
        #expect(state.openURL == nil)
    }

    @Test("a negative scheme proves absence only when all retained releases support it")
    func negativeSchemeMigration() {
        let known = app(scheme: scheme, allReleasesCapable: true)
        let legacy = app(scheme: scheme, allReleasesCapable: false)
        #expect(observe(known, schemeResult: .declared(canOpen: false)).presence == .notInstalled)
        #expect(observe(legacy, schemeResult: .declared(canOpen: false)).presence == .unknown)
        #expect(
            observe(
                legacy,
                schemeResult: .declared(canOpen: false),
                baseline: launch(id: "before"),
                latest: launch(id: "after")
            ).presence == .unknown
        )
    }

    @Test("a scheme's absence answer does not survive a newly published scheme-less build")
    func negativeSchemeAfterSchemeLessBuild() {
        let absent = observe(
            app(scheme: scheme, allReleasesCapable: true),
            schemeResult: .declared(canOpen: false)
        )
        #expect(absent.presence == .notInstalled)
        let republished = observe(
            app(),
            previous: absent,
            observedAt: Fixtures.now.addingTimeInterval(60)
        )
        #expect(republished.presence == .unknown)
        #expect(republished.build == .unknown)
    }

    @Test("no declared query scheme or no detection source leaves state unknown")
    func noSource() {
        let enabled = app(scheme: scheme, allReleasesCapable: true)
        #expect(observe(enabled).presence == .unknown)
        #expect(observe(app(), schemeResult: .undeclared).presence == .unknown)
        #expect(observe(app(), schemeResult: .declared(canOpen: false)).presence == .unknown)
    }

    @Test("only a fresh, matching local launch after positive presence supplies a build")
    func freshLocalLaunch() {
        let enabled = app(scheme: scheme)
        let before = launch(id: "old")
        let after = launch(id: "new")
        let found = observe(
            enabled,
            schemeResult: .declared(canOpen: true),
            baseline: before,
            latest: after
        )
        #expect(found.build == .localLaunch(version: "1.1", build: "42"))
        #expect(found.presence == .installed)
        #expect(
            observe(
                enabled,
                schemeResult: .declared(canOpen: true),
                baseline: before,
                latest: before
            ).build == .unknown
        )
        #expect(
            observe(
                enabled,
                schemeResult: .declared(canOpen: true),
                baseline: before,
                latest: launch(id: "new", origin: Fixtures.origin("other.example"))
            ).build == .unknown
        )
        #expect(
            observe(
                enabled,
                schemeResult: .declared(canOpen: true),
                baseline: before,
                latest: launch(id: "new", team: "OTHERTEAM")
            ).build == .unknown
        )
        #expect(
            observe(
                enabled,
                schemeResult: .declared(canOpen: true),
                baseline: before,
                latest: LocalLaunchRecord(
                    id: "new",
                    origin: origin,
                    teamID: "ABCDE12345",
                    bundleID: "dev.example.some-other-app",
                    version: "1.1",
                    build: "42",
                    launchedAt: Fixtures.now,
                    presenceScheme: scheme
                )
            ).build == .unknown
        )
        #expect(
            observe(enabled, schemeResult: .declared(canOpen: false), latest: after).build
                == .unknown
        )
    }

    @Test("a fresh local launch is Last ran evidence and never decides update availability")
    func localLaunchLeavesUpdatesUnknown() {
        let enabled = app(scheme: scheme)
        func ran(_ version: String, _ build: String) -> LocalAppState {
            observe(
                enabled,
                schemeResult: .declared(canOpen: true),
                baseline: launch(id: "old"),
                latest: launch(id: "new", version: version, build: build)
            )
        }
        #expect(ran("1.1", "900").build == .localLaunch(version: "1.1", build: "900"))
        #expect(ran("1.1", "900").updateAvailability(for: Fixtures.artifact()) == .unknown)
        #expect(
            ran("1.2", "1800000000").updateAvailability(for: Fixtures.artifact()) == .unknown
        )
        #expect(ran("1.3", "1").updateAvailability(for: Fixtures.artifact()) == .unknown)
        #expect(ran("1.9", "8").updateAvailability(version: "1.10", build: "1") == .unknown)
    }

    @Test("a same-scheme replacement after an accepted launch leaves no stale update or reinstall")
    func replacementAfterAcceptedLaunch() async {
        let enabled = app(scheme: scheme, allReleasesCapable: true)
        let records = ChangingLaunchRecords(launch(id: "old", version: "1.1", build: "900"))
        let observations = LocalObservations(
            origin: origin,
            inventory: FixedInventory(.unavailable),
            schemes: FixedSchemes(canOpen: true),
            records: records,
            catalogAPI: FakeServerAPI(),
            now: { Fixtures.now }
        )
        func refresh() async {
            let reads = records.reads
            observations.refresh([enabled], catalogComplete: true)
            await wait { records.reads > reads }
        }

        await refresh()
        #expect(observations.state(for: enabled).build == .unknown)

        // The current build runs after pkg found the app: a new record proves only that it ran.
        records.record = launch(id: "new", version: "1.2", build: "1800000000")
        await refresh()
        let lastRan = observations.state(for: enabled)
        #expect(lastRan.build == .localLaunch(version: "1.2", build: "1800000000"))
        #expect(lastRan.updateAvailability(for: enabled.current) == .unknown)

        // An older build with the same scheme replaces it and has not run: nothing observable
        // changes, so the earlier launch must not become a Reinstall or Update claim.
        await refresh()
        let replaced = observations.state(for: enabled)
        #expect(replaced.presence == .installed)
        #expect(replaced.build == .localLaunch(version: "1.2", build: "1800000000"))
        #expect(replaced.updateAvailability(for: enabled.current) == .unknown)
        #expect(replaced.updateAvailability(version: "1.3", build: "1") == .unknown)
    }

    @Test("a server report and installation request never supply local presence or updates")
    func serverHistory() {
        let history = CallerAppState(
            lastRequest: .init(artifactID: "artifact-1", requestedAt: Fixtures.now),
            lastReport: .init(version: "1.0", build: "1", lastSeenAt: Fixtures.now),
            updateAvailable: true
        )
        let state = observe(app(caller: history))
        #expect(state.presence == .unknown)
        #expect(state.build == .unknown)
        #expect(state.updateAvailability(for: Fixtures.artifact()) == .unknown)
    }

    @Test(
        "failed observation retains its last known time; missing release metadata removes updates"
    )
    func failedRefresh() {
        let observed = observe(app(), inventory: .complete([candidate()]))
        let refreshed = observe(
            app(),
            previous: observed,
            observedAt: Fixtures.now.addingTimeInterval(60)
        )
        #expect(refreshed.presence == .installed)
        #expect(refreshed.build == .exact(version: "1.1", build: "42"))
        #expect(refreshed.observedAt == Fixtures.now)
        #expect(refreshed.updateAvailability(for: nil) == .unknown)
    }

    @Test("current release is compared numerically by version then build, never by source")
    func numericComparison() {
        let exact = observe(app(), inventory: .complete([candidate(version: "1.9", build: "8")]))
        #expect(exact.updateAvailability(version: "1.10", build: "1") == .update)
        #expect(exact.updateAvailability(version: "1.9.0", build: "08") == .reinstall)
        #expect(exact.updateAvailability(version: "1.8", build: "999") == .downgrade)
        #expect(exact.updateAvailability(version: "1.9", build: "9") == .update)
        #expect(exact.updateAvailability(version: "1.9", build: "7") == .downgrade)
        #expect(exact.updateAvailability(version: "1.9", build: "not-a-build") == .unknown)
        let invalid = observe(app(), inventory: .complete([candidate(version: "beta", build: "8")]))
        #expect(invalid.build == .exact(version: "beta", build: "8"))
        #expect(invalid.updateAvailability(version: "2", build: "1") == .unknown)
    }
}

@MainActor
private final class FixedInventory: InstalledBundleInventory {
    let result: InstalledBundleInventoryResult
    init(_ result: InstalledBundleInventoryResult) { self.result = result }
    func read() async -> InstalledBundleInventoryResult { result }
}

@MainActor
private final class CountingInventory: InstalledBundleInventory {
    private(set) var reads = 0
    func read() async -> InstalledBundleInventoryResult {
        reads += 1
        return .unavailable
    }
}

/// Holds each caller until released, as a slow response would.
private final class Hold: Sendable {
    private let state = Mutex((entered: false, released: false))
    var entered: Bool { state.withLock { $0.entered } }
    func release() { state.withLock { $0.released = true } }
    func wait() async {
        state.withLock { $0.entered = true }
        while !state.withLock({ $0.released }), !Task.isCancelled {
            try? await Task.sleep(for: .milliseconds(5))
        }
    }
}

@MainActor
private final class FixedSchemes: PresenceSchemeChecking {
    var canOpen: Bool
    init(canOpen: Bool) { self.canOpen = canOpen }
    func check(_ scheme: String) -> PresenceSchemeResult { .declared(canOpen: canOpen) }
    func open(_ url: URL) async -> Bool { canOpen }
}

@MainActor
private final class NoLaunchRecords: LocalLaunchRecordReading {
    func read(origin: ServerOrigin, teamID: String, bundleID: String) -> LocalLaunchRecord? { nil }
}

@MainActor
private final class ChangingLaunchRecords: LocalLaunchRecordReading {
    var record: LocalLaunchRecord?
    private(set) var reads = 0
    init(_ record: LocalLaunchRecord?) { self.record = record }
    func read(origin: ServerOrigin, teamID: String, bundleID: String) -> LocalLaunchRecord? {
        reads += 1
        return record
    }
}
