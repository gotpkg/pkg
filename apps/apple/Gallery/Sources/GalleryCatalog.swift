import Foundation
import PkgDomain
import PkgTestSupport
import UIKit

/// A server's worth of apps in the states pkg shows: an update waiting, a build that ran, a
/// pending request, and builds this iPhone can't install.
struct GalleryCatalog {
    static let host = "pkg.malstrom.me"
    private static let team = "647GR2UNM5"

    let discovery = Fixtures.discovery(host)
    private let now: Date
    private let apps: [CatalogApp]
    private let histories: [String: [Artifact]]
    private let installations: [ReportedInstallation]
    private let artworks: [String: Artwork]

    init(now: Date) {
        self.now = now
        let fixtures = Self.fixtures(now: now)
        apps = fixtures.map(\.app)
        histories = Dictionary(uniqueKeysWithValues: fixtures.map { ($0.app.id, $0.history) })
        artworks = Dictionary(uniqueKeysWithValues: fixtures.map { ($0.app.id, $0.artwork) })
        installations = fixtures.compactMap { fixture in
            fixture.app.caller.lastReport.map { report in
                ReportedInstallation(
                    id: "installation-\(fixture.app.id)",
                    appID: fixture.app.id,
                    appName: fixture.app.name,
                    bundleID: fixture.app.bundleID,
                    version: report.version,
                    build: report.build,
                    osVersion: "27.2",
                    firstSeenAt: report.lastSeenAt.addingTimeInterval(-40 * 86_400),
                    lastSeenAt: report.lastSeenAt,
                    updateAvailable: fixture.app.caller.updateAvailable
                )
            }
        }
    }

    func configure(_ api: FakeServerAPI) {
        api.configure { state in
            state.member = Member(
                id: "member-mark",
                email: "mark@malstrom.me",
                name: "Mark Malstrom",
                initials: "MM",
                hasImage: false,
                isAdministrator: true
            )
            state.appPages[""] = Page(items: apps, nextCursor: nil)
            for app in apps {
                state.apps[app.id] = app
                state.appReleases[app.id] = Page(items: histories[app.id] ?? [], nextCursor: nil)
            }
            // Drawn when the session asks, after pkg's screens registered their fonts.
            state.artworks = artworks.mapValues { $0.png(side: 512) }
            state.installationPages[""] = Page(items: installations, nextCursor: nil)
            state.grant = InstallationGrant(
                artifactID: "any",
                itmsServicesURL: URL(string: "itms-services://?action=download-manifest")!,
                expiresAt: now.addingTimeInterval(600)
            )
        }
    }
}

extension GalleryCatalog {
    private struct Fixture {
        let app: CatalogApp
        let history: [Artifact]
        let artwork: Artwork
    }

    private struct Release {
        let version: String
        let build: String
        let daysAgo: Double
        let notes: String
    }

    private static func fixtures(now: Date) -> [Fixture] {
        func day(_ days: Double) -> Date { now.addingTimeInterval(-days * 86_400) }
        func caller(
            ran: (String, String, Double)? = nil,
            requested: Double? = nil,
            update: Bool = false
        ) -> CallerAppState {
            CallerAppState(
                lastRequest: requested.map {
                    CallerAppState.Request(artifactID: "requested", requestedAt: day($0))
                },
                lastReport: ran.map {
                    CallerAppState.Report(version: $0.0, build: $0.1, lastSeenAt: day($0.2))
                },
                updateAvailable: update
            )
        }
        func fixture(
            _ id: String,
            _ name: String,
            _ description: String,
            bundle: String,
            artwork: Artwork,
            size: Int,
            signing: Artifact.SigningMode = .adHoc,
            minimumOS: String = "27.0",
            expiresIn days: Double = 300,
            state: Artifact.State = .available,
            caller: CallerAppState = caller(),
            changes: [CompatibilityChange] = [],
            releases: [Release]
        ) -> Fixture {
            let history = releases.enumerated().map { index, release in
                Artifact(
                    id: "\(id)-\(release.build)",
                    version: release.version,
                    build: release.build,
                    size: size - index * 1_250_000,
                    minimumOS: minimumOS,
                    signingMode: signing,
                    profileExpiresAt: now.addingTimeInterval(days * 86_400),
                    publishedAt: day(release.daysAgo),
                    state: index == 0 ? state : .available,
                    isCurrent: index == 0,
                    notes: release.notes,
                    compatibilityChanges: index == 0 ? changes : []
                )
            }
            return Fixture(
                app: CatalogApp(
                    id: id,
                    name: name,
                    description: description,
                    bundleID: bundle,
                    teamID: team,
                    hasArtwork: true,
                    current: history.first,
                    caller: caller
                ),
                history: history,
                artwork: artwork
            )
        }

        return [
            fixture(
                "app_boxie",
                "Boxie",
                "Shared photo boxes for the whole family",
                bundle: "me.malstrom.boxie",
                artwork: Artwork(symbol: "shippingbox.fill", colors: [0xFF8A3D, 0xE8452C]),
                size: 64_200_000,
                caller: caller(ran: ("2.3", "412", 2), update: true),
                releases: [
                    Release(
                        version: "2.4",
                        build: "418",
                        daysAgo: 0.2,
                        notes: """
                            Boxes now open straight to the newest photos, and the grid keeps its place when you come back from a photo.

                            • Share a whole box with one link
                            • Faster thumbnails on cellular
                            • Fixes a crash when a video was still uploading
                            """
                    ),
                    Release(
                        version: "2.3",
                        build: "412",
                        daysAgo: 9,
                        notes:
                            "Captions sync across everyone's phones. Fixes photos that showed up twice."
                    ),
                    Release(
                        version: "2.2",
                        build: "397",
                        daysAgo: 23,
                        notes: "A new box picker, and dark mode for the photo viewer."
                    ),
                    Release(
                        version: "2.1",
                        build: "380",
                        daysAgo: 41,
                        notes: "Live Photos play in the viewer. Uploads resume after a restart."
                    ),
                    Release(
                        version: "2.0",
                        build: "355",
                        daysAgo: 66,
                        notes:
                            "Boxes for the whole family: invite people by email and choose who can add photos."
                    ),
                ]
            ),
            fixture(
                "app_pkg",
                "pkg",
                "Install and update the apps on your pkg server",
                bundle: "me.malstrom.pkg",
                artwork: Artwork(wordmark: true),
                size: 18_400_000,
                caller: caller(ran: ("0.1.2", "1796780919", 0.003)),
                releases: [
                    Release(
                        version: "0.1.2",
                        build: "1796780919",
                        daysAgo: 1,
                        notes: """
                            • Signing in right after opening a connection link no longer hangs.
                            • Connecting to an address that isn't a pkg server says so.
                            • Answers pkg can't understand tell you what to do.
                            """
                    ),
                    Release(
                        version: "0.1.2",
                        build: "1796777448",
                        daysAgo: 2,
                        notes:
                            "pkg servers have new names: a server identifies itself by its address."
                    ),
                    Release(
                        version: "0.1.1",
                        build: "1796500112",
                        daysAgo: 6,
                        notes: "Opening a new-build notification shows that app's page."
                    ),
                ]
            ),
            fixture(
                "app_fieldnotes",
                "Field Notes",
                "Notes that sync through your own server",
                bundle: "me.malstrom.fieldnotes",
                artwork: Artwork(symbol: "leaf.fill", colors: [0x4CC38A, 0x177E64]),
                size: 23_900_000,
                caller: caller(ran: ("1.8", "77", 0.05)),
                releases: [
                    Release(
                        version: "1.8",
                        build: "77",
                        daysAgo: 6,
                        notes: "Search finds words inside photos of handwriting. Notes open faster."
                    ),
                    Release(
                        version: "1.7",
                        build: "70",
                        daysAgo: 30,
                        notes: "Pin notes to the top of a notebook."
                    ),
                ]
            ),
            fixture(
                "app_tally",
                "Tally",
                "Count anything, together",
                bundle: "me.malstrom.tally",
                artwork: Artwork(symbol: "number", colors: [0x6E7BFF, 0x3D3FD8]),
                size: 11_200_000,
                caller: caller(requested: 0.12),
                releases: [
                    Release(
                        version: "3.0",
                        build: "12",
                        daysAgo: 3,
                        notes: "Counters you share update live for everyone in the room."
                    )
                ]
            ),
            fixture(
                "app_updates",
                "Updates Sample",
                "Updates itself through pkg",
                bundle: "me.malstrom.pkg.updates-sample",
                artwork: Artwork(symbol: "arrow.down.circle.fill", colors: [0x2BB5F2, 0x1170C4]),
                size: 4_100_000,
                signing: .development,
                caller: caller(ran: ("1.0", "4", 4), update: true),
                changes: [
                    CompatibilityChange(
                        kind: .keychainAccessGroups,
                        previous: ["647GR2UNM5.me.malstrom.pkg.updates"],
                        current: ["647GR2UNM5.dev.gotpkg.pkg.updates"]
                    )
                ],
                releases: [
                    Release(
                        version: "1.0",
                        build: "5",
                        daysAgo: 1,
                        notes: "Reads pkg's renamed update group."
                    ),
                    Release(version: "1.0", build: "4", daysAgo: 14, notes: "Keeps a short note."),
                ]
            ),
            fixture(
                "app_lantern",
                "Lantern",
                "A reading lamp for long PDFs",
                bundle: "me.malstrom.lantern",
                artwork: Artwork(symbol: "lightbulb.max.fill", colors: [0xFFD84D, 0xF29A1E]),
                size: 38_700_000,
                minimumOS: "28.0",
                releases: [
                    Release(
                        version: "0.9",
                        build: "31",
                        daysAgo: 12,
                        notes: "Remembers where you stopped in every document."
                    )
                ]
            ),
            fixture(
                "app_harbor",
                "Harbor",
                "Watches the boats come in",
                bundle: "me.malstrom.harbor",
                artwork: Artwork(symbol: "sailboat.fill", colors: [0x8E9BB0, 0x4A5568]),
                size: 15_000_000,
                expiresIn: -4,
                releases: [
                    Release(
                        version: "1.1",
                        build: "9",
                        daysAgo: 370,
                        notes: "Tide times for the harbor you choose."
                    )
                ]
            ),
            fixture(
                "app_plain",
                "Plain Sample",
                "The same app, without in-app updates",
                bundle: "me.malstrom.pkg.plain-sample",
                artwork: Artwork(symbol: "doc.text.fill", colors: [0xB7B2A3, 0x77736A]),
                size: 3_900_000,
                signing: .development,
                releases: [
                    Release(version: "1.0", build: "5", daysAgo: 1, notes: "Keeps a short note.")
                ]
            ),
        ]
    }
}

/// An app icon drawn for the gallery: a glyph on a gradient, or pkg's own yellow square.
struct Artwork {
    var symbol = ""
    var colors: [Int] = []
    var wordmark = false

    func png(side: CGFloat) -> Data {
        let bounds = CGRect(x: 0, y: 0, width: side, height: side)
        let format = UIGraphicsImageRendererFormat()
        format.scale = 1
        return UIGraphicsImageRenderer(bounds: bounds, format: format).pngData { context in
            if wordmark {
                drawWordmark(in: bounds, context: context.cgContext)
            } else {
                drawGlyph(in: bounds, context: context.cgContext)
            }
        }
    }

    private func drawGlyph(in bounds: CGRect, context: CGContext) {
        let cgColors = colors.map { Self.color($0).cgColor } as CFArray
        let gradient = CGGradient(colorsSpace: nil, colors: cgColors, locations: [0, 1])!
        context.drawLinearGradient(
            gradient,
            start: CGPoint(x: 0, y: 0),
            end: CGPoint(x: bounds.maxX, y: bounds.maxY),
            options: []
        )
        let configuration = UIImage.SymbolConfiguration(
            pointSize: bounds.width * 0.42,
            weight: .semibold
        )
        guard
            let image = UIImage(systemName: symbol, withConfiguration: configuration)?
                .withTintColor(.white, renderingMode: .alwaysOriginal)
        else { return }
        let size = image.size
        image.draw(
            in: CGRect(
                x: (bounds.width - size.width) / 2,
                y: (bounds.height - size.height) / 2,
                width: size.width,
                height: size.height
            )
        )
    }

    private func drawWordmark(in bounds: CGRect, context: CGContext) {
        context.setFillColor(Self.color(0xFED90A).cgColor)
        context.fill(bounds)
        let font =
            UIFont(name: "Barlow-ExtraBoldItalic", size: bounds.width * 0.42)
            ?? .systemFont(ofSize: bounds.width * 0.42, weight: .black)
        let text = NSAttributedString(
            string: "pkg",
            attributes: [.font: font, .foregroundColor: Self.color(0x161619)]
        )
        let size = text.size()
        text.draw(
            at: CGPoint(x: (bounds.width - size.width) / 2, y: (bounds.height - size.height) / 2)
        )
    }

    private static func color(_ rgb: Int) -> UIColor {
        UIColor(
            red: CGFloat((rgb >> 16) & 0xFF) / 255,
            green: CGFloat((rgb >> 8) & 0xFF) / 255,
            blue: CGFloat(rgb & 0xFF) / 255,
            alpha: 1
        )
    }
}
