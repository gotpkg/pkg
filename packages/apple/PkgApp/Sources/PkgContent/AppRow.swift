import DesignSystem
import PkgDomain
import PkgFeature
import SwiftUI

/// One app in a list: icon, name, what it is, where the member's copy stands, and its action.
public struct AppRow: View {
    let app: CatalogApp
    let artwork: Data?
    let action: AppAction
    let installability: Installability?
    let localState: LocalAppState
    let currentReleaseKnown: Bool
    let showsSeparator: Bool
    let perform: () -> Void
    let open: (() -> Void)?

    public init(
        app: CatalogApp,
        artwork: Data?,
        action: AppAction,
        installability: Installability?,
        localState: LocalAppState = .unknown,
        currentReleaseKnown: Bool = true,
        showsSeparator: Bool = true,
        perform: @escaping () -> Void,
        open: (() -> Void)? = nil
    ) {
        self.app = app
        self.artwork = artwork
        self.action = action
        self.installability = installability
        self.localState = localState
        self.currentReleaseKnown = currentReleaseKnown
        self.showsSeparator = showsSeparator
        self.perform = perform
        self.open = open
    }

    /// Around the icon as well as the text, so a row with little text is still taller than its
    /// icon and neighboring icons never touch.
    private static let verticalPadding: CGFloat = 12

    public var body: some View {
        HStack(spacing: 14) {
            AppIcon(artwork, side: 64)
                .padding(.vertical, Self.verticalPadding)
            HStack(spacing: 12) {
                VStack(alignment: .leading, spacing: 3) {
                    Text(app.name)
                        .font(.body.weight(.semibold))
                        .foregroundStyle(Color.pkgLabel)
                        .lineLimit(1)
                    if let description = app.description {
                        Text(description)
                            .font(.subheadline)
                            .foregroundStyle(Color.pkgSecondaryLabel)
                            .lineLimit(1)
                    }
                    status
                    if localState.openURL != nil, let open {
                        Button("Open", action: open)
                            .font(.footnote.weight(.semibold))
                            .buttonStyle(.borderless)
                            .accessibilityLabel("Open \(app.name)")
                    }
                }
                Spacer(minLength: 4)
                if app.current != nil {
                    ActionCapsule(action, style: .tinted, perform: perform)
                }
            }
            .padding(.vertical, Self.verticalPadding)
            .frame(maxHeight: .infinity)
            .overlay(alignment: .bottom) {
                if showsSeparator {
                    Rectangle().fill(Color.pkgSeparator).frame(height: 1 / 3)
                }
            }
        }
        .contentShape(.rect)
    }

    @ViewBuilder private var status: some View {
        let status = RowStatus(
            app: app,
            localState: localState,
            installability: installability,
            currentReleaseKnown: currentReleaseKnown
        )
        HStack(spacing: 5) {
            if let symbol = status.symbol {
                Image(systemName: symbol).imageScale(.small).accessibilityHidden(true)
            }
            ViewThatFits(in: .horizontal) {
                Text(status.text).lineLimit(1)
                Text(status.shortText).lineLimit(1)
            }
        }
        .font(.footnote.weight(status.tone == .plain ? .regular : .semibold))
        .foregroundStyle(status.color)
        .padding(.top, 1)
    }
}

/// The short line under an app's name: its version, and the member's copy or why it can't install.
public struct RowStatus: Equatable {
    public enum Tone: Equatable {
        case plain
        case accent
        case warning
    }

    public let text: String
    /// The same in fewer words, for a narrow row.
    public let shortText: String
    public let symbol: String?
    public let tone: Tone

    public init(
        app: CatalogApp,
        localState: LocalAppState = .unknown,
        installability: Installability?,
        currentReleaseKnown: Bool = true
    ) {
        let date =
            localState.observedAt.map {
                " · Checked \($0.formatted(.relative(presentation: .named)))"
            } ?? ""
        let copy: String
        switch localState.presence {
        case .unknown:
            copy = "Unknown on this iPhone"
        case .notInstalled:
            copy = "Not installed"
        case .installed:
            switch localState.build {
            case .unknown:
                copy = "Installed · Build unknown"
            case .localLaunch(let version, let build):
                copy = "Installed · Last ran \(version) (\(build))"
            case .exact(let installedVersion, let installedBuild):
                let relation = localState.updateAvailability(
                    for: currentReleaseKnown ? app.current : nil
                )
                let suffix = relation == .downgrade ? " · Installing is a downgrade" : ""
                copy = "Installed \(installedVersion) (\(installedBuild))\(suffix)"
            }
        }
        let reason =
            currentReleaseKnown
            ? (installability.flatMap(PkgCopy.shortInstallability)
                ?? (app.current == nil ? "No build offered" : nil))
            : "Current build unavailable"
        let update =
            currentReleaseKnown
            && localState.updateAvailability(for: app.current) == .update && reason == nil
        (text, shortText, symbol, tone) = (
            copy + date + (reason.map { " · \($0)" } ?? ""), copy,
            reason != nil
                ? "exclamationmark.triangle.fill"
                : update ? "arrow.down.circle.fill" : nil,
            reason != nil ? .warning : update ? .accent : .plain
        )
    }

    public var color: Color {
        switch tone {
        case .plain: .pkgSecondaryLabel
        case .accent: .pkgTint
        case .warning: .pkgWarning
        }
    }
}
