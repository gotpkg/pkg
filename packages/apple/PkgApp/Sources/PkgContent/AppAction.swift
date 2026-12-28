import DesignSystem
import PkgDomain
import PkgFeature
import SwiftUI

/// The one action an app's row or header offers for its current build, and how loudly.
public enum AppAction: Equatable, Sendable {
    /// Unknown presence or build, or a missing copy: Install without claiming an upgrade.
    case install
    /// The current build matches this iPhone's known build.
    case reinstall
    /// An earlier build from the history: a quiet Install.
    case installEarlier
    case update
    case requesting
    case requested
    /// No current build, or this iPhone can't install it: a disabled Install.
    case unavailable

    public init(
        app: CatalogApp,
        localState: LocalAppState = .unknown,
        installability: Installability?,
        handoff: HandoffState
    ) {
        guard let current = app.current, installability == .installable else {
            self = .unavailable
            return
        }
        switch handoff {
        case .requestingGrant(let id) where id == current.id:
            self = .requesting
        case .requested(let id, _) where id == current.id:
            self = .requested
        default:
            switch localState.updateAvailability(for: current) {
            case .update: self = .update
            case .reinstall: self = .reinstall
            case .unknown, .downgrade: self = .install
            }
        }
    }

    /// A historical build offers Reinstall only when it matches this iPhone's known build.
    public init(
        build artifact: Artifact,
        of app: CatalogApp?,
        installability: Installability,
        handoff: HandoffState,
        localState: LocalAppState = .unknown
    ) {
        if artifact.isCurrent, let app {
            self.init(
                app: app,
                localState: localState,
                installability: installability,
                handoff: handoff
            )
            return
        }
        guard installability == .installable else {
            self = .unavailable
            return
        }
        let installed = localState.updateAvailability(for: artifact) == .reinstall
        switch handoff {
        case .requestingGrant(let id) where id == artifact.id: self = .requesting
        case .requested(let id, _) where id == artifact.id: self = .requested
        default: self = installed ? .reinstall : artifact.isCurrent ? .install : .installEarlier
        }
    }

    public var title: String {
        switch self {
        case .install, .requesting, .unavailable: "Install"
        case .installEarlier: "Install Earlier Build"
        case .reinstall: "Reinstall"
        case .update: "Update"
        case .requested: "Requested"
        }
    }

    public var isProminent: Bool { self == .install || self == .update }
    public var isEnabled: Bool {
        self == .install || self == .reinstall || self == .installEarlier || self == .update
    }
}

/// pkg's capsule action, the counterpart of the App Store's Get button. When it is the thing to
/// do it is yellow: filled with ink type, or in a list a yellow tint with yellow type, so a
/// column of rows doesn't turn into a column of yellow. Otherwise it is quiet.
public struct ActionCapsule: View {
    let action: AppAction
    let size: Size
    let style: Style
    let perform: () -> Void

    public enum Size: Sendable {
        case compact
        case large
    }

    public enum Style: Sendable {
        case filled
        /// For rows in a list.
        case tinted
    }

    public init(
        _ action: AppAction,
        size: Size = .compact,
        style: Style = .filled,
        perform: @escaping () -> Void
    ) {
        self.action = action
        self.size = size
        self.style = style
        self.perform = perform
    }

    private var isYellow: Bool { action.isProminent || action == .requesting }
    private var filled: Bool { isYellow && style == .filled }

    private var background: Color {
        if filled { return .pkgYellow }
        return isYellow ? Color.pkgYellow.opacity(0.2) : .pkgFill
    }

    public var body: some View {
        Button(action: perform) {
            ZStack {
                Text(action.title).opacity(action == .requesting ? 0 : 1)
                if action == .requesting {
                    ProgressView().controlSize(.small).tint(filled ? Color.pkgInk : Color.pkgTint)
                }
            }
            .font(size == .large ? .body.weight(.bold) : .subheadline.weight(.bold))
            .foregroundStyle(
                filled
                    ? Color.pkgInk : action == .unavailable ? Color.pkgTertiaryLabel : Color.pkgTint
            )
            .padding(.horizontal, size == .large ? 26 : 16)
            .frame(minWidth: size == .large ? 112 : 78, minHeight: size == .large ? 40 : 30)
            .background(Capsule().fill(background))
            .contentShape(.capsule)
            .opacity(action == .unavailable ? 0.45 : 1)
        }
        .buttonStyle(PressFade())
        .disabled(!action.isEnabled)
        .accessibilityLabel(action.title)
    }
}

/// Dims a control while it's pressed.
struct PressFade: ButtonStyle {
    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .opacity(configuration.isPressed ? 0.62 : 1)
            .animation(.easeOut(duration: 0.12), value: configuration.isPressed)
    }
}
