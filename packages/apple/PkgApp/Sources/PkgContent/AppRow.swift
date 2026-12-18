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
    let showsSeparator: Bool
    let perform: () -> Void

    public init(
        app: CatalogApp,
        artwork: Data?,
        action: AppAction,
        installability: Installability?,
        showsSeparator: Bool = true,
        perform: @escaping () -> Void
    ) {
        self.app = app
        self.artwork = artwork
        self.action = action
        self.installability = installability
        self.showsSeparator = showsSeparator
        self.perform = perform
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
        let status = RowStatus(app: app, installability: installability)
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

    public init(app: CatalogApp, installability: Installability?) {
        guard let current = app.current else {
            (text, shortText, symbol, tone) = ("No build offered", "No build", nil, .plain)
            return
        }
        let version = "Version \(current.version)"
        if let installability, let reason = PkgCopy.shortInstallability(installability) {
            (text, shortText, symbol, tone) = (
                reason, reason, "exclamationmark.triangle.fill", .warning
            )
        } else if app.caller.updateAvailable, let report = app.caller.lastReport {
            // Builds of one version differ only in their build numbers.
            let (new, old) =
                report.version == current.version
                ? ("\(current.version) (\(current.build))", "\(report.version) (\(report.build))")
                : (current.version, report.version)
            (text, shortText, symbol, tone) = (
                "Version \(old) → \(new)", "\(old) → \(new)", "arrow.down.circle.fill", .accent
            )
        } else if let report = app.caller.lastReport {
            let ran = report.lastSeenAt.formatted(.relative(presentation: .named))
            (text, shortText, symbol, tone) = ("\(version) · Ran \(ran)", "Ran \(ran)", nil, .plain)
        } else if let request = app.caller.lastRequest {
            let requested = request.requestedAt.formatted(.relative(presentation: .named))
            (text, shortText, symbol, tone) = (
                "\(version) · Requested \(requested)", "Requested \(requested)", nil, .plain
            )
        } else {
            let size = PkgCopy.size(current.size)
            (text, shortText, symbol, tone) = ("\(version) · \(size)", version, nil, .plain)
        }
    }

    public var color: Color {
        switch tone {
        case .plain: .pkgSecondaryLabel
        case .accent: .pkgTint
        case .warning: .pkgWarning
        }
    }
}
