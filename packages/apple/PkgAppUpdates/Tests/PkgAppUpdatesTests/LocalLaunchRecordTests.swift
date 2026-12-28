import Foundation
import Security
import Testing

@testable import PkgAppUpdates

@MainActor
@Suite("Local launch records", .timeLimit(.minutes(1)))
struct LocalLaunchRecordTests {
    func upToDateHarness(
        reportsLaunches: Bool = false,
        pinnedOrigin: URL? = nil,
        bundle: Bundle? = nil
    ) -> Harness {
        let harness = Harness(
            reportsLaunches: reportsLaunches,
            pinnedOrigin: pinnedOrigin,
            bundle: bundle
        )
        harness.loader.script { request in
            request.url?.path.hasSuffix("/check") == true ? Fixtures.upToDate : .noContent()
        }
        return harness
    }

    /// Activates the app and returns once the controller has written `count` records in total.
    func activate(_ harness: Harness, untilRecords count: Int) async throws {
        try await harness.activate()
        try await harness.launchRecords.written.wait(untilAtLeast: count)
    }

    @Test("Records the running build for the shared item's origin when the app becomes active")
    func recordsActivation() async throws {
        let harness = upToDateHarness()
        try await activate(harness, untilRecords: 1)
        let write = try #require(harness.launchRecords.writes.first)
        #expect(write.accessGroup == Fixtures.accessGroup)
        #expect(write.record.origin == Fixtures.origin)
        #expect(write.record.teamIdentifier == "ABCDE12345")
        #expect(write.record.bundleIdentifier == Fixtures.bundleIdentifier)
        #expect(write.record.version == "1.0")
        #expect(write.record.build == "10")
        #expect(write.record.launchedAt == harness.clock.now)
        #expect(write.record.presenceScheme == nil)
        #expect(harness.loader.calls(to: "launch-reports").isEmpty)
    }

    @Test("Records a new launch with a fresh identifier on every activation")
    func recordsEveryActivation() async throws {
        let harness = upToDateHarness()
        try await activate(harness, untilRecords: 1)
        let firstLaunch = harness.clock.now

        harness.activity.set(active: false)
        harness.clock.advance(by: .seconds(30))
        try await activate(harness, untilRecords: 2)
        let returnFromBackground = harness.clock.now

        harness.relaunch()
        harness.clock.advance(by: .seconds(30))
        try await activate(harness, untilRecords: 3)

        let records = harness.launchRecords.records
        #expect(records.count == 3)
        #expect(Set(records.map(\.id)).count == 3)
        #expect(
            records.map(\.launchedAt) == [firstLaunch, returnFromBackground, harness.clock.now]
        )
        #expect(records.allSatisfy { $0.origin == Fixtures.origin && $0.build == "10" })
    }

    @Test("Records every activation while keeping the server launch-report cadence")
    func reportingCadenceUnchanged() async throws {
        let harness = upToDateHarness(reportsLaunches: true)
        try await activate(harness, untilRecords: 1)
        await harness.settleLaunchReport()
        harness.activity.set(active: false)
        try await activate(harness, untilRecords: 2)
        await harness.settleLaunchReport()
        #expect(harness.launchRecords.records.count == 2)
        #expect(harness.loader.calls(to: "launch-reports").count == 1)

        harness.relaunch()
        try await activate(harness, untilRecords: 3)
        await harness.settleLaunchReport()
        #expect(harness.launchRecords.records.count == 3)
        #expect(harness.loader.calls(to: "launch-reports").count == 2)
    }

    @Test("Records the launch without waiting for the server to answer")
    func recordsBeforeServerAnswers() async throws {
        let harness = Harness()
        harness.activity.set(active: true)
        try await harness.launchRecords.written.wait(untilAtLeast: 1)
        let check = try await harness.loader.call(0)
        #expect(harness.launchRecords.records.first?.origin == Fixtures.origin)
        check.reply(Fixtures.upToDate)
    }

    @Test("Records a launch while Retry-After suspends requests to the server")
    func recordsDuringRetryAfter() async throws {
        let harness = Harness()
        harness.loader.script { _ in
            StubReply(statusCode: 503, body: Data(), headers: ["Retry-After": "3600"])
        }
        try await activate(harness, untilRecords: 1)
        harness.activity.set(active: false)
        harness.clock.advance(by: .seconds(60))
        try await activate(harness, untilRecords: 2)
        #expect(harness.loader.allCalls.count == 1)
        #expect(harness.launchRecords.records.last?.launchedAt == harness.clock.now)
    }

    @Test("Records the pinned origin when pkg has not connected")
    func pinnedOriginWithoutSharedItem() async throws {
        let harness = upToDateHarness(pinnedOrigin: Fixtures.otherOrigin)
        harness.credentials.lookup = .notFound
        try await activate(harness, untilRecords: 1)
        #expect(harness.launchRecords.records.map(\.origin) == [Fixtures.otherOrigin])
    }

    @Test("Records the pinned origin rather than a shared item from another server")
    func pinnedOriginWinsOverSharedItem() async throws {
        let harness = upToDateHarness(pinnedOrigin: Fixtures.otherOrigin)
        try await activate(harness, untilRecords: 1)
        #expect(harness.launchRecords.records.map(\.origin) == [Fixtures.otherOrigin])
    }

    @Test("Records the origin of a readable shared item that has expired")
    func expiredSharedItem() async throws {
        let harness = upToDateHarness()
        harness.credentials.lookup = Fixtures.sharedItem(
            expiresAt: Date(timeIntervalSince1970: 1_800_000_000)
        )
        try await activate(harness, untilRecords: 1)
        #expect(harness.launchRecords.records.map(\.origin) == [Fixtures.origin])
    }

    @Test(
        "Writes no record when neither a pin nor a readable shared item names an origin",
        arguments: [
            SharedItemLookup.notFound,
            .unreadable,
            .missingEntitlement,
            .found(Data("not json".utf8)),
            Fixtures.sharedItem(origin: "http://apps.example.com"),
        ]
    )
    func noRecordWithoutOrigin(lookup: SharedItemLookup) async throws {
        let harness = upToDateHarness()
        harness.credentials.lookup = lookup
        try await harness.activate()

        harness.credentials.lookup = Fixtures.sharedItem()
        harness.activity.set(active: false)
        try await activate(harness, untilRecords: 1)
        #expect(harness.launchRecords.records.map(\.origin) == [Fixtures.origin])
    }

    nonisolated static let presenceSchemeCases: [(String, [[String]], String?)] = [
        (
            "com.example.bundle",
            [["pkg-4ff8f93ba9c4f577f7fb9bc13e0257e7266c2d11943e183ee09f569041c798cc"]],
            "pkg-4ff8f93ba9c4f577f7fb9bc13e0257e7266c2d11943e183ee09f569041c798cc"
        ),
        (
            "com.example.bundle",
            [
                ["boxie"],
                ["pkg-4ff8f93ba9c4f577f7fb9bc13e0257e7266c2d11943e183ee09f569041c798cc"],
            ],
            "pkg-4ff8f93ba9c4f577f7fb9bc13e0257e7266c2d11943e183ee09f569041c798cc"
        ),
        ("com.example.bundle", [], nil),
        (
            "com.example.bundle",
            [["pkg-fe200b850034a808c981e0c0c9b2293efc64053cf4e66c20cfc0dacfe241f94f"]],
            nil
        ),
        (
            "Com.Example.Boxie",
            [["pkg-6c6d31317e60cddd8a6bffc335b5fb1b5cdc63ae1b3cf233313e7a4bf1b449e9"]],
            "pkg-6c6d31317e60cddd8a6bffc335b5fb1b5cdc63ae1b3cf233313e7a4bf1b449e9"
        ),
        (
            "Com.Example.Boxie",
            [["pkg-fe200b850034a808c981e0c0c9b2293efc64053cf4e66c20cfc0dacfe241f94f"]],
            nil
        ),
        (
            "com.example.cafe\u{301}",
            [["pkg-dcac2894ced42dbb6c30f353daa27398f743bf083c43eae17f3ce4a1e60b304a"]],
            "pkg-dcac2894ced42dbb6c30f353daa27398f743bf083c43eae17f3ce4a1e60b304a"
        ),
        (
            "com.example.cafe\u{301}",
            [["pkg-38bf132b933b46157b160d7908d09a68f1c6595f9eb0af7d3627251e8efadd42"]],
            nil
        ),
    ]

    @Test(
        "Records the presence scheme only when the bundle registers the exact hash of its identifier",
        arguments: presenceSchemeCases
    )
    func presenceScheme(
        bundleIdentifier: String,
        urlSchemes: [[String]],
        expected: String?
    ) async throws {
        let bundle = try TestBundle(
            bundleIdentifier: bundleIdentifier,
            version: "2.1",
            build: "7",
            urlSchemes: urlSchemes
        )
        let harness = upToDateHarness(bundle: bundle.bundle)
        try await activate(harness, untilRecords: 1)
        let record = try #require(harness.launchRecords.records.first)
        #expect(Array(record.bundleIdentifier.utf8) == Array(bundleIdentifier.utf8))
        #expect(record.version == "2.1")
        #expect(record.build == "7")
        #expect(record.presenceScheme == expected)
    }
}

@Suite("Local launch record keychain item")
struct LocalLaunchRecordKeychainTests {
    func record(
        id: UUID = UUID(),
        origin: URL = Fixtures.origin,
        bundleIdentifier: String = Fixtures.bundleIdentifier,
        version: String = "1.0",
        build: String = "10",
        presenceScheme: String? = nil
    ) -> LocalLaunchRecord {
        LocalLaunchRecord(
            id: id,
            origin: origin,
            teamIdentifier: "ABCDE12345",
            bundleIdentifier: bundleIdentifier,
            version: version,
            build: build,
            launchedAt: Date(timeIntervalSince1970: 1_800_000_000),
            presenceScheme: presenceScheme
        )
    }

    func attributes(_ record: LocalLaunchRecord) -> [CFString: Any] {
        KeychainLocalLaunchRecordStore.attributes(for: record, accessGroup: Fixtures.accessGroup)
    }

    func account(_ record: LocalLaunchRecord) -> String? {
        attributes(record)[kSecAttrAccount] as? String
    }

    func storedValues(_ record: LocalLaunchRecord) throws -> [String: Any] {
        let data = try #require(attributes(record)[kSecValueData] as? Data)
        return try #require(try JSONSerialization.jsonObject(with: data) as? [String: Any])
    }

    @Test(
        "Stores a generic password in the shared group, on this device only and never synchronized"
    )
    func itemSemantics() {
        let attributes = attributes(record())
        #expect(attributes[kSecClass] as? String == kSecClassGenericPassword as String)
        #expect(attributes[kSecAttrService] as? String == "dev.gotpkg.pkg.updates")
        #expect(attributes[kSecAttrAccessGroup] as? String == Fixtures.accessGroup)
        #expect(
            attributes[kSecAttrAccessible] as? String
                == kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly as String
        )
        #expect(attributes[kSecAttrSynchronizable] as? Bool != true)
    }

    @Test(
        "Keys the item by server origin and hashed bundle identity, apart from the shared credential"
    )
    func itemKey() throws {
        let key = try #require(account(record()))
        #expect(key != "update-credential")
        #expect(!key.contains(Fixtures.bundleIdentifier))
        #expect(account(record(version: "1.1", build: "20", presenceScheme: "pkg-x")) == key)
        #expect(account(record(origin: Fixtures.otherOrigin)) != key)
        #expect(account(record(bundleIdentifier: "com.example.other")) != key)
        #expect(account(record(bundleIdentifier: "Com.Example.Boxie")) != key)
    }

    @Test("Stores the launch's identifier, origin, identity, build, and scheme or null")
    func itemValue() throws {
        let id = UUID()
        let scheme = "pkg-fe200b850034a808c981e0c0c9b2293efc64053cf4e66c20cfc0dacfe241f94f"
        let withScheme = try storedValues(record(id: id, presenceScheme: scheme))
        let strings = withScheme.values.compactMap { $0 as? String }
        #expect(strings.contains { $0.lowercased() == id.uuidString.lowercased() })
        for expected in [
            "https://apps.example.com", "ABCDE12345", Fixtures.bundleIdentifier, "1.0", "10",
            scheme,
        ] {
            #expect(strings.contains(expected), "missing \(expected)")
        }

        let withoutScheme = try storedValues(record(id: id))
        #expect(withoutScheme.count == withScheme.count)
        #expect(withoutScheme.values.contains { $0 is NSNull })
        #expect(!withoutScheme.values.contains { ($0 as? String)?.hasPrefix("pkg-") == true })
    }
}
