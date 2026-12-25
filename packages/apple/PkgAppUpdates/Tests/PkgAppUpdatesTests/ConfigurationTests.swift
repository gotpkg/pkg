import Foundation
import Testing

@testable import PkgAppUpdates

@Suite("Configuration")
struct ConfigurationTests {
    func configuration(
        accessGroup: String = Fixtures.accessGroup,
        pinnedOrigin: URL? = nil,
        checkInterval: Duration = UpdateConfiguration.defaultCheckInterval
    ) throws(UpdateConfigurationError) -> UpdateConfiguration {
        try UpdateConfiguration(
            keychainAccessGroup: accessGroup,
            pinnedOrigin: pinnedOrigin,
            checkInterval: checkInterval,
            installationMode: .manual,
            reportsLaunches: true,
            runningBuild: Fixtures.runningBuild()
        )
    }

    @Test("Defaults to manual installation, launch reports, and a 15-minute interval")
    func defaults() throws {
        let bundle = try TestBundle(version: "1.0", build: "10")
        let configuration = try UpdateConfiguration(
            keychainAccessGroup: Fixtures.accessGroup,
            bundle: bundle.bundle
        )
        #expect(configuration.checkInterval == .seconds(900))
        #expect(configuration.reportsLaunches)
        #expect(configuration.pinnedOrigin == nil)
        guard case .manual = configuration.installationMode else {
            Issue.record("Expected manual installation")
            return
        }
    }

    @Test("Takes the team identifier from the access group's prefix")
    func teamFromAccessGroup() throws {
        #expect(try configuration().teamIdentifier == "ABCDE12345")
    }

    @Test(
        "Refuses an access group without a team prefix",
        arguments: [
            "dev.gotpkg.pkg.updates", "ABCDE1234.dev.gotpkg.pkg.updates",
            "abcde12345.dev.gotpkg", "ABCDE12345.", "",
        ]
    )
    func refusesAccessGroup(accessGroup: String) {
        #expect(throws: UpdateConfigurationError.invalidKeychainAccessGroup(accessGroup)) {
            try configuration(accessGroup: accessGroup)
        }
    }

    @Test("Accepts 60 seconds and refuses anything shorter")
    func minimumInterval() throws {
        #expect(try configuration(checkInterval: .seconds(60)).checkInterval == .seconds(60))
        #expect(throws: UpdateConfigurationError.checkIntervalTooShort(.seconds(59))) {
            try configuration(checkInterval: .seconds(59))
        }
    }

    @Test("Normalizes a pinned origin and refuses anything that is not an HTTPS origin")
    func pinnedOrigins() throws {
        #expect(
            try configuration(pinnedOrigin: URL(string: "HTTPS://Apps.Example.com:443/")!)
                .pinnedOrigin == Fixtures.origin
        )
        for invalid in [
            "http://apps.example.com", "https://apps.example.com/server",
            "https://u@apps.example.com", "ftp://x",
        ] {
            let url = URL(string: invalid)!
            #expect(throws: UpdateConfigurationError.invalidPinnedOrigin(url)) {
                try configuration(pinnedOrigin: url)
            }
        }
    }

    @Test("Reads the running build from the bundle and refuses unusable versions")
    func runningBuildFromBundle() throws {
        let bundle = try TestBundle(version: "2.1", build: "1700000000")
        let build = try RunningBuild(bundle: bundle.bundle)
        #expect(build.bundleIdentifier == "com.example.bundle")
        #expect(build.version == "2.1")
        #expect(build.build == "1700000000")
        #expect(build.profileExpiresAt == nil)
        #expect(throws: UpdateConfigurationError.invalidVersion("1.0 beta")) {
            try RunningBuild(bundle: TestBundle(version: "1.0 beta", build: "1").bundle)
        }
        #expect(throws: UpdateConfigurationError.invalidBuild(nil)) {
            try RunningBuild(bundle: TestBundle(version: "1.0", build: nil).bundle)
        }
    }

    @Test("Reads the embedded provisioning profile's expiry")
    func provisioningExpiry() throws {
        let expiry = Date(timeIntervalSince1970: 1_830_000_000)
        let plist = try PropertyListSerialization.data(
            fromPropertyList: ["ExpirationDate": expiry, "TeamIdentifier": ["ABCDE12345"]],
            format: .xml,
            options: 0
        )
        let profile = Data([0x30, 0x82, 0x0A, 0x00]) + plist + Data([0x00, 0xA0, 0x82])
        #expect(EmbeddedProvisioningProfile.expirationDate(inProfile: profile) == expiry)
        #expect(
            EmbeddedProvisioningProfile.expirationDate(inProfile: Data("not a profile".utf8)) == nil
        )

        let bundle = try TestBundle(version: "1.0", build: "1", profile: profile)
        #expect(try RunningBuild(bundle: bundle.bundle).profileExpiresAt == expiry)
    }
}

/// A bundle written to a temporary directory with the given Info.plist values.
struct TestBundle {
    let bundle: Bundle

    init(
        bundleIdentifier: String = "com.example.bundle",
        version: String?,
        build: String?,
        profile: Data? = nil,
        urlSchemes: [[String]] = []
    ) throws {
        let directory = FileManager.default.temporaryDirectory.appending(
            path: "\(UUID().uuidString).bundle"
        )
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        var info: [String: Any] = [
            "CFBundleIdentifier": bundleIdentifier, "CFBundlePackageType": "BNDL",
        ]
        info["CFBundleShortVersionString"] = version
        info["CFBundleVersion"] = build
        if !urlSchemes.isEmpty {
            info["CFBundleURLTypes"] = urlSchemes.map { ["CFBundleURLSchemes": $0] }
        }
        let plist = try PropertyListSerialization.data(
            fromPropertyList: info,
            format: .xml,
            options: 0
        )
        try plist.write(to: directory.appending(path: "Info.plist"))
        if let profile {
            try profile.write(to: directory.appending(path: "embedded.mobileprovision"))
        }
        bundle = try #require(Bundle(url: directory))
    }
}
