import CoreGraphics
import Foundation
import PkgDomain
import Testing

@Suite("Numeric versions")
struct NumericVersionTests {
    @Test("versions compare numerically with missing components as zero")
    func ordering() throws {
        let v = { (text: String) in try #require(NumericVersion(text)) }
        #expect(try v("1.10") > v("1.9"))
        #expect(try v("2") == v("2.0.0"))
        #expect(try v("27.0") < v("27.0.1"))
    }

    @Test(
        "anything but one to three numeric components is not a version",
        arguments: ["", "1.", "1.2.3.4", "a", "1.-2", "١"]
    )
    func invalid(text: String) {
        #expect(NumericVersion(text) == nil)
    }
}

@Suite("Audience")
struct AudienceTests {
    @Test("All members among an app's groups means every member")
    func allMembers() {
        let groups: [Audience.Group] = [
            .init(name: "All members", isBuiltIn: true), .init(name: "Family", isBuiltIn: false),
        ]
        #expect(Audience(groups: groups) == .allMembers)
    }

    @Test("custom groups alone name who can download, and none leaves administrators only")
    func customGroups() {
        let family = Audience.Group(name: "Family", isBuiltIn: false)
        #expect(Audience(groups: [family]) == .groups(["Family"]))
        #expect(Audience(groups: []) == .administratorsOnly)
    }
}

@Suite("Installability")
struct InstallabilityTests {
    let now = Date(timeIntervalSince1970: 2_000_000_000)

    func artifact(
        state: Artifact.State = .available,
        expiresIn: TimeInterval = 3600,
        minimumOS: String = "27.0"
    )
        -> Artifact
    {
        Artifact(
            id: "a1",
            version: "1.0",
            build: "5",
            size: 10,
            minimumOS: minimumOS,
            signingMode: .development,
            profileExpiresAt: now.addingTimeInterval(expiresIn),
            publishedAt: now,
            state: state,
            isCurrent: true,
            notes: "",
            compatibilityChanges: []
        )
    }

    @Test("an available, unexpired build for this iOS can be installed")
    func installable() {
        #expect(artifact().installability(onOS: NumericVersion("27.0")!, at: now) == .installable)
    }

    @Test("withdrawn, expired, unknown and too-new builds are not offered, each with its reason")
    func notOffered() {
        let os = NumericVersion("27.0")!
        #expect(artifact(state: .withdrawn).installability(onOS: os, at: now) == .withdrawn)
        #expect(
            artifact(expiresIn: -1).installability(onOS: os, at: now)
                == .profileExpired(now.addingTimeInterval(-1))
        )
        #expect(artifact(state: .other("paused")).installability(onOS: os, at: now) == .unavailable)
        #expect(
            artifact(minimumOS: "27.2").installability(onOS: os, at: now)
                == .requiresNewerOS("27.2")
        )
    }
}

@Suite("Shared update item")
struct SharedUpdateItemTests {
    let origin = try! ServerOrigin("https://server.example")
    let now = Date(timeIntervalSince1970: 1_800_000_000)

    @Test("the item round-trips as the JSON PkgAppUpdates reads")
    func json() throws {
        let item = SharedUpdateItem(
            origin: origin,
            protocolVersion: 1,
            credential: "pkgu_secret",
            expiresAt: Date(timeIntervalSince1970: 1_800_000_000.5)
        )
        let fields = try #require(
            try JSONSerialization.jsonObject(with: item.encoded()) as? [String: Any]
        )
        #expect(fields["origin"] as? String == "https://server.example")
        #expect(fields["protocolVersion"] as? Int == 1)
        #expect(fields["credential"] as? String == "pkgu_secret")
        #expect(fields["expiresAt"] as? String == "2027-01-15T08:00:00.500Z")
        #expect(SharedUpdateItem(decoding: item.encoded()) == item)
        #expect(SharedUpdateItem(decoding: Data("not json".utf8)) == nil)
    }

    @Test("an item for another server or close to expiry needs renewal")
    func renewal() throws {
        let fresh = SharedUpdateItem(
            origin: origin,
            protocolVersion: 1,
            credential: "c",
            expiresAt: now.addingTimeInterval(20 * 86_400)
        )
        #expect(!fresh.needsRenewal(signedInTo: origin, at: now))
        #expect(fresh.needsRenewal(signedInTo: try ServerOrigin("https://other.example"), at: now))
        #expect(fresh.needsRenewal(signedInTo: origin, at: now.addingTimeInterval(14 * 86_400)))
    }
}

@Suite("Notification references")
struct NotificationReferenceTests {
    @Test("only a complete pkg dictionary with an https origin is a reference")
    func parsing() throws {
        let reference = NotificationReference(userInfo: [
            "aps": ["alert": ["title": "New build"]],
            "pkg": ["origin": "https://server.example", "app": "app1", "artifact": "art1"],
        ])
        #expect(reference?.origin == (try ServerOrigin("https://server.example")))
        #expect(reference?.appID == "app1")
        #expect(NotificationReference(userInfo: ["pkg": ["app": "app1", "artifact": "a"]]) == nil)
        #expect(
            NotificationReference(userInfo: [
                "pkg": ["origin": "http://server.example", "app": "a", "artifact": "b"]
            ]) == nil
        )
    }
}

@Suite("Sealed notification details")
struct NotificationDetailsTests {
    /// Sealed by server-core's `sealNotificationDetails` with this key and nonce bytes of 7.
    let sealed =
        "BwcHBwcHBwcHBwcHkeFHMgaOVtJ0N0gBEFC0r9awKby+PO3+0IzjIAgiBzgboHw/dmmvhzUi6rx4YnR8h1U2VgaM5s5DVLhILmSqwXWDa7vpfL8HpMc3oVxlf60NUqKa0d+R6FSYbQpw2kGoZIB1LFbuIfgCsZ/TEbQIKYp8"
    let key = Data((1...32).map { UInt8($0) })

    func userInfo(origin: String = "https://server.example", sealed: String? = nil) -> [String: Any]
    {
        [
            "pkg": [
                "origin": origin, "app": "app1", "artifact": "art1",
                "sealed": sealed ?? self.sealed,
            ]
        ]
    }

    @Test("the server's sealed details open into a title and the notes' first line")
    func opens() throws {
        let details = try #require(NotificationDetails(userInfo: userInfo(), key: key))
        #expect(details.title == "Boxie 2.4 (418)")
        #expect(details.body == "Boxes open straight to the newest photos.")
    }

    @Test("details under another key, for another reference, or garbled do not open")
    func refuses() {
        #expect(
            NotificationDetails(userInfo: userInfo(), key: Data(repeating: 0, count: 32)) == nil
        )
        #expect(
            NotificationDetails(userInfo: userInfo(origin: "https://other.example"), key: key)
                == nil
        )
        #expect(NotificationDetails(userInfo: userInfo(sealed: "not base64"), key: key) == nil)
        #expect(
            NotificationDetails(userInfo: ["pkg": ["origin": "https://server.example"]], key: key)
                == nil
        )
    }

    @Test("without notes the body says a new build is available")
    func noNotes() throws {
        let details = try JSONDecoder().decode(
            NotificationDetails.self,
            from: Data(#"{"name":"Tally","version":"1.0","build":"7"}"#.utf8)
        )
        #expect(details.title == "Tally 1.0 (7)")
        #expect(details.body == "A new build is available.")
    }

    @Test("each content key is 32 fresh random bytes for its sign-in")
    func randomKeys() {
        let first = NotificationContentKey.random(for: "client-1")
        #expect(first.key.count == 32)
        #expect(first.clientInstallationID == "client-1")
        #expect(first.key != NotificationContentKey.random(for: "client-1").key)
    }
}

@Suite("Profile image crop")
struct ProfileImageCropTests {
    @Test("a frame maps to the square of pixels it shows")
    func mapping() {
        let crop = ProfileImageCrop(
            imageSize: CGSize(width: 4000, height: 3000),
            frameOrigin: CGPoint(x: 100, y: 50),
            frameSide: 300,
            scale: 0.1
        )
        #expect(crop.rect == CGRect(x: 1000, y: 0, width: 3000, height: 3000))
        #expect(crop.outputSide == 1024)
    }

    @Test("a square is kept inside the image and never larger than it")
    func clamped() {
        let crop = ProfileImageCrop(
            imageSize: CGSize(width: 600, height: 800),
            frameOrigin: CGPoint(x: -50, y: 700),
            frameSide: 2000,
            scale: 1
        )
        #expect(crop.rect == CGRect(x: 0, y: 200, width: 600, height: 600))
        #expect(crop.outputSide == 600)
    }

    @Test("the centered square is the largest that fits")
    func centered() {
        #expect(
            ProfileImageCrop.centered(in: CGSize(width: 300, height: 100)).rect
                == CGRect(x: 100, y: 0, width: 100, height: 100)
        )
    }
}
