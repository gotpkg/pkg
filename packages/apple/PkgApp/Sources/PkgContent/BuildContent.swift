import DesignSystem
import PkgDomain
import PkgFeature
import SwiftUI

/// Every retained build of an app, newest first, as the App Store lists an app's versions. A
/// wide screen shows the selected build beside the list rather than on a page of its own.
public struct BuildHistoryContent: View {
    let model: AppDetailModel
    let artworks: ArtworkStore
    let scrolled: (Bool) -> Void
    let open: (Artifact) -> Void
    let install: (Artifact) -> Void
    @State private var width: CGFloat = 0
    @State private var selectedID: String?

    public init(
        model: AppDetailModel,
        artworks: ArtworkStore,
        scrolled: @escaping (Bool) -> Void,
        open: @escaping (Artifact) -> Void,
        install: @escaping (Artifact) -> Void
    ) {
        self.model = model
        self.artworks = artworks
        self.scrolled = scrolled
        self.open = open
        self.install = install
    }

    private var isWide: Bool { width >= 780 }

    private var selected: Artifact? {
        model.history.first { $0.id == selectedID } ?? model.history.first
    }

    public var body: some View {
        Group {
            if isWide, let selected {
                HStack(spacing: 0) {
                    list.frame(width: 380)
                    Rectangle().fill(Color.pkgSeparator).frame(width: 1 / 3)
                    BuildContent(
                        model: model,
                        artifact: selected,
                        artworks: artworks,
                        scrolled: { _ in },
                        install: { install(selected) }
                    )
                    .id(selected.id)
                }
            } else {
                list
            }
        }
        .onGeometryChange(for: CGFloat.self) {
            $0.size.width
        } action: {
            width = $0
        }
        .background(Color.pkgBackground)
    }

    private var list: some View {
        ScrollView {
            LazyVStack(alignment: .leading, spacing: 0) {
                if let app = model.app {
                    HStack(spacing: 12) {
                        AppIcon(model.artwork ?? artworks.artwork[app.id], side: 40)
                        VStack(alignment: .leading, spacing: 1) {
                            Text(app.name).font(.subheadline.weight(.semibold))
                            Text(app.description ?? app.bundleID)
                                .font(.footnote)
                                .foregroundStyle(Color.pkgSecondaryLabel)
                                .lineLimit(1)
                        }
                    }
                    .padding(.bottom, 8)
                }
                ForEach(model.history) { artifact in
                    let isSelected = isWide && artifact.id == selected?.id
                    Button {
                        if isWide { selectedID = artifact.id } else { open(artifact) }
                    } label: {
                        BuildRow(
                            artifact: artifact,
                            installability: model.installability(of: artifact),
                            isYourCopy: model.app?.caller.lastReport.map {
                                $0.version == artifact.version && $0.build == artifact.build
                            } ?? false
                        )
                        .padding(.horizontal, isWide ? 12 : 0)
                        .background(
                            isSelected ? Color.pkgFill : .clear,
                            in: .rect(cornerRadius: 16, style: .continuous)
                        )
                        .overlay {
                            if isSelected {
                                RoundedRectangle(cornerRadius: 16, style: .continuous)
                                    .strokeBorder(Color.pkgTint.opacity(0.6), lineWidth: 1.5)
                            }
                        }
                        .padding(.horizontal, isWide ? -12 : 0)
                    }
                    .buttonStyle(PressFade())
                    .accessibilityIdentifier("history.build.\(artifact.id)")
                    .accessibilityAddTraits(isSelected ? .isSelected : [])
                    .onAppear {
                        if artifact.id == model.history.last?.id, model.hasMoreHistory {
                            model.loadHistory()
                        }
                    }
                }
                footer.padding(.top, 16)
            }
            .padding(.horizontal, 20)
            .padding(.bottom, 32)
            .frame(maxWidth: 680)
            .frame(maxWidth: .infinity, alignment: .leading)
        }
        .onScrolledUnderBar(scrolled)
        .scrollEdgeEffectStyle(.soft, for: .bottom)
    }

    @ViewBuilder private var footer: some View {
        switch model.historyStatus {
        case .failed(let failure):
            Text(PkgCopy.failure(failure))
                .font(.footnote)
                .foregroundStyle(Color.pkgDanger)
        case .loading where model.history.isEmpty:
            ProgressView().frame(maxWidth: .infinity)
        default:
            Text(PkgCopy.earlierBuild)
                .font(.footnote)
                .foregroundStyle(Color.pkgSecondaryLabel)
        }
    }
}

/// One build in the history: version, when, whether it can be installed, and its notes.
struct BuildRow: View {
    let artifact: Artifact
    let installability: Installability
    /// The newest build the member's apps reported running.
    let isYourCopy: Bool

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            HStack(alignment: .firstTextBaseline, spacing: 8) {
                Text(artifact.version)
                    .font(.pkgHeading(22, relativeTo: .title3))
                    .foregroundStyle(Color.pkgLabel)
                Text("(\(artifact.build))")
                    .font(.subheadline)
                    .foregroundStyle(Color.pkgSecondaryLabel)
                if artifact.isCurrent {
                    Badge("CURRENT", color: .pkgSecondaryLabel)
                }
                if isYourCopy {
                    Badge("YOUR COPY", color: .pkgSuccess)
                }
                Spacer(minLength: 8)
                Text(artifact.publishedAt.formatted(.relative(presentation: .named)))
                    .font(.subheadline)
                    .foregroundStyle(Color.pkgSecondaryLabel)
                Image(systemName: "chevron.forward")
                    .font(.footnote.weight(.semibold))
                    .foregroundStyle(Color.pkgTertiaryLabel)
            }
            if let reason = PkgCopy.shortInstallability(installability) {
                Label(reason, systemImage: "exclamationmark.triangle.fill")
                    .font(.footnote.weight(.semibold))
                    .foregroundStyle(Color.pkgWarning)
            }
            if !artifact.notes.isEmpty {
                Text(artifact.notes)
                    .font(.subheadline)
                    .foregroundStyle(Color.pkgLabel)
                    .lineLimit(3)
                    .multilineTextAlignment(.leading)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(.vertical, 20)
        .overlay(alignment: .bottom) {
            Rectangle().fill(Color.pkgSeparator).frame(height: 1 / 3)
        }
        .contentShape(.rect)
    }
}

/// A short uppercase tag beside a build's version.
struct Badge: View {
    let text: String
    let color: Color

    init(_ text: String, color: Color) {
        self.text = text
        self.color = color
    }

    var body: some View {
        Text(text)
            .font(.caption.weight(.bold))
            .tracking(0.4)
            .foregroundStyle(color)
            .padding(.horizontal, 8)
            .padding(.vertical, 3)
            .background(color.opacity(0.16), in: .capsule)
            .fixedSize()
    }
}

/// One build: what it is, the action, warnings, its notes and its information.
public struct BuildContent: View {
    let model: AppDetailModel
    let artifact: Artifact
    let artworks: ArtworkStore
    let scrolled: (Bool) -> Void
    let install: () -> Void
    @State private var confirmingEarlier = false

    private var isYourCopy: Bool {
        model.app?.caller.lastReport.map {
            $0.version == artifact.version && $0.build == artifact.build
        } ?? false
    }

    public init(
        model: AppDetailModel,
        artifact: Artifact,
        artworks: ArtworkStore,
        scrolled: @escaping (Bool) -> Void,
        install: @escaping () -> Void
    ) {
        self.model = model
        self.artifact = artifact
        self.artworks = artworks
        self.scrolled = scrolled
        self.install = install
    }

    public var body: some View {
        let installability = model.installability(of: artifact)
        let action = AppAction(
            build: artifact,
            of: model.app,
            installability: installability,
            handoff: model.handoff
        )
        ScrollView {
            VStack(alignment: .leading, spacing: 0) {
                HStack(alignment: .top, spacing: 18) {
                    AppIcon(model.artwork ?? artworks.artwork[model.appID], side: 96)
                    VStack(alignment: .leading, spacing: 4) {
                        Text(model.app?.name ?? "")
                            .font(.pkgDisplay(28, relativeTo: .title))
                            .foregroundStyle(Color.pkgLabel)
                            .lineLimit(1)
                            .accessibilityAddTraits(.isHeader)
                        HStack(spacing: 8) {
                            Text("Version \(artifact.version) (\(artifact.build))")
                                .font(.subheadline)
                                .foregroundStyle(Color.pkgSecondaryLabel)
                            if artifact.isCurrent {
                                Badge("CURRENT", color: .pkgSecondaryLabel)
                            }
                            if isYourCopy {
                                Badge("YOUR COPY", color: .pkgSuccess)
                            }
                        }
                        Spacer(minLength: 10)
                        if action != .unavailable {
                            ActionCapsule(action, size: .large) {
                                if action == .installEarlier {
                                    confirmingEarlier = true
                                } else {
                                    install()
                                }
                            }
                            .accessibilityIdentifier("release.install")
                        }
                    }
                    .frame(minHeight: 96, alignment: .topLeading)
                }
                .padding(.top, 8)
                .alert("Install an Earlier Build?", isPresented: $confirmingEarlier) {
                    Button("Install \(artifact.version) (\(artifact.build))", action: install)
                    Button("Cancel", role: .cancel) {}
                } message: {
                    Text("It replaces the copy on this iPhone. \(PkgCopy.earlierBuild)")
                }
                handoffMessage
                Rectangle().fill(Color.pkgSeparator).frame(height: 1 / 3).padding(.top, 20)
                FactsStrip(artifact: artifact)
                Rectangle().fill(Color.pkgSeparator).frame(height: 1 / 3)
                Callouts(
                    artifact: artifact,
                    installability: installability,
                    isEarlier: !artifact.isCurrent
                )
                if !artifact.notes.isEmpty {
                    VStack(alignment: .leading, spacing: 10) {
                        SectionTitle("What's New")
                        Text(artifact.notes)
                            .font(.body)
                            .foregroundStyle(Color.pkgLabel)
                            .fixedSize(horizontal: false, vertical: true)
                    }
                    .padding(.top, 28)
                }
                VStack(alignment: .leading, spacing: 12) {
                    SectionTitle("Information")
                    InformationRows(rows: [
                        ("Signing", PkgCopy.signingMode(artifact.signingMode)),
                        (
                            "Published",
                            artifact.publishedAt.formatted(date: .abbreviated, time: .shortened)
                        ),
                    ])
                    .padding(.horizontal, 16)
                    .background(Color.pkgSurface, in: .rect(cornerRadius: 18, style: .continuous))
                }
                .padding(.top, 28)
                Text(PkgCopy.replacesCopy)
                    .font(.footnote)
                    .foregroundStyle(Color.pkgSecondaryLabel)
                    .padding(.top, 20)
            }
            .padding(.horizontal, 20)
            .padding(.bottom, 32)
            .frame(maxWidth: 720)
            .frame(maxWidth: .infinity, alignment: .leading)
        }
        .onScrolledUnderBar(scrolled)
        .scrollEdgeEffectStyle(.soft, for: .bottom)
        .background(Color.pkgBackground)
    }

    @ViewBuilder private var handoffMessage: some View {
        if model.handoff.artifactID == artifact.id {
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
    }
}
