import DesignSystem
import PkgDomain
import PkgFeature
import SwiftUI

/// One app's page: header with the action, the current build's facts, warnings, the member's
/// copy, what's new, and the build's information.
public struct AppDetailContent: View {
    public struct Callbacks {
        let install: () -> Void
        let showHistory: () -> Void
        /// Whether any content has scrolled under the navigation bar.
        let scrolled: (Bool) -> Void
        /// Whether the header's icon has started under the navigation bar.
        let iconCovered: (Bool) -> Void
        /// Whether the header's action has scrolled under the navigation bar.
        let actionCovered: (Bool) -> Void

        public init(
            install: @escaping () -> Void,
            showHistory: @escaping () -> Void,
            scrolled: @escaping (Bool) -> Void,
            iconCovered: @escaping (Bool) -> Void,
            actionCovered: @escaping (Bool) -> Void
        ) {
            self.install = install
            self.showHistory = showHistory
            self.scrolled = scrolled
            self.iconCovered = iconCovered
            self.actionCovered = actionCovered
        }
    }

    let model: AppDetailModel
    let artworks: ArtworkStore
    let callbacks: Callbacks

    public init(model: AppDetailModel, artworks: ArtworkStore, callbacks: Callbacks) {
        self.model = model
        self.artworks = artworks
        self.callbacks = callbacks
    }

    private var artwork: Data? { model.artwork ?? artworks.artwork[model.appID] }
    @State private var width: CGFloat = 0

    /// Wide enough to set the build's information beside what's new.
    private var isWide: Bool { width >= 780 }

    public var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 0) {
                if let app = model.app {
                    page(app)
                } else {
                    status.padding(.top, 40).frame(maxWidth: .infinity)
                }
            }
            .padding(.horizontal, 20)
            .padding(.bottom, 32)
            .frame(maxWidth: isWide ? 1040 : 720)
            .frame(maxWidth: .infinity)
        }
        .scrollIndicators(.hidden)
        .scrollEdgeEffectStyle(.soft, for: .bottom)
        .onGeometryChange(for: CGFloat.self) {
            $0.size.width
        } action: {
            width = $0
        }
        .onScrolledUnderBar(callbacks.scrolled)
        // As the App Store's does, the bar shows the icon once the header's starts under it, and
        // the action only once the header's has gone, so two never show at once.
        .onScrollGeometryChange(for: Bool.self) { geometry in
            geometry.contentOffset.y + geometry.contentInsets.top > 44
        } action: { _, covered in
            callbacks.iconCovered(covered)
        }
        .onScrollGeometryChange(for: Bool.self) { geometry in
            geometry.contentOffset.y + geometry.contentInsets.top > 140
        } action: { _, covered in
            callbacks.actionCovered(covered)
        }
        .background(Color.pkgBackground)
    }

    @ViewBuilder private func page(_ app: CatalogApp) -> some View {
        let installability = app.current.map(model.installability(of:))
        let action = AppAction(app: app, installability: installability, handoff: model.handoff)
        AppHeader(
            app: app,
            artwork: artwork,
            action: action,
            installability: installability,
            install: callbacks.install
        )
        handoffMessage
        status.padding(.top, 8)
        if let current = app.current {
            Rectangle().fill(Color.pkgSeparator).frame(height: 1 / 3).padding(.top, 20)
            FactsStrip(artifact: current, versionCaption: "LATEST")
            Rectangle().fill(Color.pkgSeparator).frame(height: 1 / 3)
            if isWide {
                HStack(alignment: .top, spacing: 36) {
                    VStack(alignment: .leading, spacing: 0) {
                        Callouts(artifact: current, installability: installability)
                        WhatsNew(artifact: current, showHistory: callbacks.showHistory)
                    }
                    .frame(maxWidth: .infinity, alignment: .leading)
                    VStack(alignment: .leading, spacing: 0) {
                        BuildInformation(app: app, artifact: current)
                        replacesCopy
                    }
                    .frame(width: min(400, width * 0.4))
                }
            } else {
                Callouts(artifact: current, installability: installability)
                WhatsNew(artifact: current, showHistory: callbacks.showHistory)
                BuildInformation(app: app, artifact: current)
                replacesCopy
            }
        }
    }

    private var replacesCopy: some View {
        Text(PkgCopy.replacesCopy)
            .font(.footnote)
            .foregroundStyle(Color.pkgSecondaryLabel)
            .padding(.top, 16)
    }

    @ViewBuilder private var handoffMessage: some View {
        switch model.handoff {
        case .requested:
            Label(PkgCopy.requested, systemImage: "checkmark.circle.fill")
                .font(.footnote)
                .foregroundStyle(Color.pkgSecondaryLabel)
                .padding(.top, 16)
                .accessibilityIdentifier("release.handoff")
        case .failed(_, let failure):
            Label(PkgCopy.handoff(failure), systemImage: "exclamationmark.circle.fill")
                .font(.footnote)
                .foregroundStyle(Color.pkgDanger)
                .padding(.top, 16)
                .accessibilityIdentifier("release.handoff")
        case .idle, .requestingGrant:
            EmptyView()
        }
    }

    @ViewBuilder private var status: some View {
        switch model.status {
        case .failed(let failure):
            Text(PkgCopy.failure(failure))
                .font(.footnote)
                .foregroundStyle(Color.pkgDanger)
                .accessibilityIdentifier("detail.status")
        case .loading where model.app == nil:
            ProgressView().accessibilityIdentifier("detail.status")
        case .loaded where model.app?.current == nil:
            Text("The server offers no build of this app now.")
                .font(.footnote)
                .foregroundStyle(Color.pkgSecondaryLabel)
                .accessibilityIdentifier("detail.status")
        default:
            EmptyView()
        }
    }
}

/// The app's icon, name, what it is, and its action, as at the top of an App Store page.
struct AppHeader: View {
    let app: CatalogApp
    let artwork: Data?
    let action: AppAction
    let installability: Installability?
    let install: () -> Void

    var body: some View {
        HStack(alignment: .top, spacing: 18) {
            AppIcon(artwork, side: 118)
            VStack(alignment: .leading, spacing: 4) {
                Text(app.name)
                    .font(.pkgDisplay(30, relativeTo: .title))
                    .foregroundStyle(Color.pkgLabel)
                    .lineLimit(2)
                    .minimumScaleFactor(0.75)
                    .accessibilityAddTraits(.isHeader)
                    .accessibilityIdentifier("detail.name")
                if let description = app.description {
                    Text(description)
                        .font(.subheadline)
                        .foregroundStyle(Color.pkgSecondaryLabel)
                        .lineLimit(2)
                }
                Spacer(minLength: 12)
                if action == .unavailable {
                    if let installability, let reason = PkgCopy.shortInstallability(installability)
                    {
                        Label(reason, systemImage: "exclamationmark.triangle.fill")
                            .font(.footnote.weight(.semibold))
                            .foregroundStyle(Color.pkgWarning)
                    }
                } else {
                    ActionCapsule(action, size: .large, perform: install)
                        .accessibilityIdentifier("release.install")
                }
                if let copy = PkgCopy.yourCopy(app.caller) {
                    Text(copy)
                        .font(.footnote)
                        .foregroundStyle(Color.pkgSecondaryLabel)
                        .padding(.top, 4)
                        .accessibilityIdentifier("detail.yourCopy")
                }
            }
            .frame(minHeight: 118, alignment: .topLeading)
        }
        .padding(.top, 8)
    }
}

/// The current build's numbers in a row of columns, like the App Store's ratings strip. A
/// narrow screen sets them in two rows rather than clipping a column.
struct FactsStrip: View {
    let artifact: Artifact
    var versionCaption = "VERSION"

    private struct Fact: Identifiable {
        let caption: String
        let value: String
        let detail: String
        var warns = false
        var id: String { caption }
    }

    var body: some View {
        ViewThatFits(in: .horizontal) {
            row(facts)
            VStack(spacing: 16) {
                row(Array(facts.prefix(2)))
                row(Array(facts.dropFirst(2)))
            }
        }
        .padding(.vertical, 14)
    }

    private func row(_ facts: [Fact]) -> some View {
        HStack(alignment: .top, spacing: 0) {
            ForEach(Array(facts.enumerated()), id: \.element.id) { index, fact in
                if index > 0 {
                    Rectangle().fill(Color.pkgSeparator).frame(width: 1 / 3, height: 44)
                        .padding(.top, 6)
                }
                VStack(spacing: 4) {
                    Text(fact.caption)
                        .font(.pkgEyebrow(13, relativeTo: .caption))
                        .tracking(0.8)
                        .foregroundStyle(Color.pkgTertiaryLabel)
                    Text(fact.value)
                        .font(.title3.weight(.bold))
                        .foregroundStyle(fact.warns ? Color.pkgWarning : Color.pkgSecondaryLabel)
                    Text(fact.detail)
                        .font(.footnote)
                        .foregroundStyle(fact.warns ? Color.pkgWarning : Color.pkgSecondaryLabel)
                }
                .lineLimit(1)
                .fixedSize()
                .frame(minWidth: 76, maxWidth: .infinity)
                .padding(.horizontal, 4)
                .accessibilityElement(children: .combine)
            }
        }
    }

    private var facts: [Fact] {
        let size = PkgCopy.size(artifact.size).split(separator: " ")
        let days =
            Calendar.current.dateComponents(
                [.day],
                from: .now,
                to: artifact.profileExpiresAt
            ).day ?? 0
        return [
            Fact(
                caption: versionCaption,
                value: artifact.version,
                detail: "Build \(artifact.build)"
            ),
            Fact(
                caption: "SIZE",
                value: size.first.map(String.init) ?? "",
                detail: size.dropFirst().joined(separator: " ")
            ),
            Fact(caption: "REQUIRES", value: "iOS \(artifact.minimumOS)", detail: "or later"),
            days >= 0
                ? Fact(
                    caption: "EXPIRES",
                    value: "\(days) \(days == 1 ? "day" : "days")",
                    detail: artifact.profileExpiresAt.formatted(
                        .dateTime.month(.abbreviated).day().year()
                    ),
                    warns: days <= 30
                )
                : Fact(
                    caption: "EXPIRED",
                    value: "\(-days) \(days == -1 ? "day" : "days") ago",
                    detail: artifact.profileExpiresAt.formatted(
                        .dateTime.month(.abbreviated).day().year()
                    ),
                    warns: true
                ),
        ]
    }
}

/// Why this iPhone can't install the build, what changed since the previous build, and whether
/// it is older than the current one.
struct Callouts: View {
    let artifact: Artifact
    let installability: Installability?
    var isEarlier = false

    var body: some View {
        let reason = installability.flatMap(PkgCopy.installability)
        let notes =
            [reason].compactMap { $0 } + artifact.compatibilityChanges.map(PkgCopy.compatibility)
            + (isEarlier ? [PkgCopy.earlierBuild] : [])
        if !notes.isEmpty {
            VStack(alignment: .leading, spacing: 10) {
                ForEach(notes, id: \.self) { note in
                    Label {
                        Text(note).foregroundStyle(Color.pkgLabel)
                    } icon: {
                        Image(systemName: "exclamationmark.triangle.fill")
                            .foregroundStyle(Color.pkgWarning)
                    }
                    .font(.subheadline)
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(16)
            .background(
                Color.pkgWarning.opacity(0.12),
                in: .rect(cornerRadius: 18, style: .continuous)
            )
            .padding(.top, 20)
        }
    }
}

/// The current build's release notes. The title leads to every earlier build, as the App
/// Store's What's New leads to its version history.
struct WhatsNew: View {
    let artifact: Artifact
    let showHistory: () -> Void
    @State private var expanded = false

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            Button(action: showHistory) {
                HStack(alignment: .firstTextBaseline, spacing: 6) {
                    Text("What's New").foregroundStyle(Color.pkgLabel)
                    Image(systemName: "chevron.forward")
                        .font(.headline.weight(.bold))
                        .foregroundStyle(Color.pkgTertiaryLabel)
                    Spacer()
                }
                .font(.pkgHeading(24))
                .contentShape(.rect)
            }
            .buttonStyle(PressFade())
            .accessibilityLabel("What's New, Build History")
            .accessibilityIdentifier("detail.history")
            HStack {
                Text("Version \(artifact.version) (\(artifact.build))")
                Spacer()
                Text(artifact.publishedAt.formatted(.relative(presentation: .named)))
            }
            .font(.subheadline)
            .foregroundStyle(Color.pkgSecondaryLabel)
            if !artifact.notes.isEmpty {
                let truncates = !expanded && Self.isLong(artifact.notes)
                // Collapsed, a blank line between paragraphs would leave "more" alone on it.
                Text(truncates ? Self.withoutBlankLines(artifact.notes) : artifact.notes)
                    .font(.body)
                    .foregroundStyle(Color.pkgLabel)
                    .lineLimit(truncates ? 4 : nil)
                    .fixedSize(horizontal: false, vertical: true)
                    .overlay(alignment: .bottomTrailing) {
                        if truncates {
                            Button("more") { withAnimation(.snappy) { expanded = true } }
                                .font(.body.weight(.semibold))
                                .foregroundStyle(Color.pkgTint)
                                .padding(.leading, 36)
                                .background(
                                    LinearGradient(
                                        stops: [
                                            .init(color: .pkgBackground.opacity(0), location: 0),
                                            .init(color: .pkgBackground, location: 0.45),
                                        ],
                                        startPoint: .leading,
                                        endPoint: .trailing
                                    )
                                )
                        }
                    }
            }
        }
        .padding(.top, 24)
    }

    private static func withoutBlankLines(_ notes: String) -> String {
        notes.split(whereSeparator: \.isNewline).joined(separator: "\n")
    }

    private static func isLong(_ notes: String) -> Bool {
        notes.count > 200 || notes.split(whereSeparator: \.isNewline).count > 4
    }
}

/// The build's details, label on the left and value on the right, in a card as the App Store
/// groups an app's Information.
struct BuildInformation: View {
    let app: CatalogApp
    let artifact: Artifact

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            SectionTitle("Information")
            InformationRows(rows: [
                ("Team ID", app.teamID),
                ("Bundle ID", app.bundleID),
                ("Signing", PkgCopy.signingMode(artifact.signingMode)),
                ("Published", artifact.publishedAt.formatted(date: .abbreviated, time: .shortened)),
            ])
            .padding(.horizontal, 16)
            .background(Color.pkgSurface, in: .rect(cornerRadius: 18, style: .continuous))
        }
        .padding(.top, 24)
    }
}

/// Label and value rows divided by hairlines.
public struct InformationRows: View {
    let rows: [(String, String)]

    public init(rows: [(String, String)]) {
        self.rows = rows
    }

    public var body: some View {
        VStack(spacing: 0) {
            ForEach(Array(rows.enumerated()), id: \.offset) { index, row in
                HStack(alignment: .firstTextBaseline, spacing: 16) {
                    Text(row.0).foregroundStyle(Color.pkgSecondaryLabel)
                    Spacer(minLength: 8)
                    Text(row.1)
                        .foregroundStyle(Color.pkgLabel)
                        .multilineTextAlignment(.trailing)
                        .fixedSize(horizontal: false, vertical: true)
                        .layoutPriority(1)
                        .textSelection(.enabled)
                }
                .font(.body)
                .padding(.vertical, 11)
                .overlay(alignment: .bottom) {
                    if index < rows.count - 1 {
                        Rectangle().fill(Color.pkgSeparator).frame(height: 1 / 3)
                    }
                }
                .accessibilityElement(children: .combine)
            }
        }
    }
}

extension View {
    /// Reports whether content has scrolled under the navigation bar, so the bar can turn
    /// translucent.
    public func onScrolledUnderBar(_ action: @escaping (Bool) -> Void) -> some View {
        onScrollGeometryChange(for: Bool.self) { geometry in
            geometry.contentOffset.y + geometry.contentInsets.top > 1
        } action: { _, scrolled in
            action(scrolled)
        }
    }
}

/// A section's title in pkg's heading face.
public struct SectionTitle: View {
    let text: String

    public init(_ text: String) {
        self.text = text
    }

    public var body: some View {
        Text(text)
            .font(.pkgHeading(24))
            .foregroundStyle(Color.pkgLabel)
            .accessibilityAddTraits(.isHeader)
    }
}
