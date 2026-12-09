import DesignSystem
import PkgDomain
import SwiftUI
import UIKit

/// A newly published build as a card on the app's own color: its icon, what changed, the version
/// and the action. A yellow icon, which turns olive when darkened, glows on ink instead.
public struct FeaturedBuildCard: View {
    let app: CatalogApp
    let artwork: Data?
    let action: AppAction
    let perform: () -> Void
    /// The screen's appearance: the card itself is always dark.
    @Environment(\.colorScheme) private var colorScheme

    public init(app: CatalogApp, artwork: Data?, action: AppAction, perform: @escaping () -> Void) {
        self.app = app
        self.artwork = artwork
        self.action = action
        self.perform = perform
    }

    public var body: some View {
        ZStack(alignment: .bottomLeading) {
            background
            AppIcon(artwork, side: 112)
                .shadow(color: .black.opacity(0.35), radius: 18, y: 10)
                .rotationEffect(.degrees(-7))
                .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topTrailing)
                .padding(.top, 20)
                .padding(.trailing, 24)
            VStack(alignment: .leading, spacing: 6) {
                Text(eyebrow)
                    .lineLimit(1)
                    .font(.pkgEyebrow(13))
                    .tracking(1.2)
                    .foregroundStyle(.white.opacity(0.82))
                Text(app.name)
                    .font(.pkgDisplay(36))
                    .foregroundStyle(.white)
                    .lineLimit(1)
                    .minimumScaleFactor(0.7)
                if let headline {
                    Text(headline)
                        .font(.subheadline.weight(.medium))
                        .foregroundStyle(.white.opacity(0.92))
                        .lineLimit(2, reservesSpace: true)
                        .fixedSize(horizontal: false, vertical: true)
                }
                HStack(alignment: .center, spacing: 12) {
                    if let current = app.current {
                        Text("Version \(current.version) (\(current.build))")
                            .font(.footnote.weight(.medium))
                            .foregroundStyle(.white.opacity(0.78))
                    }
                    Spacer(minLength: 8)
                    if action != .unavailable {
                        ActionCapsule(action, perform: perform)
                    }
                }
                .padding(.top, 8)
            }
            .padding(20)
        }
        .frame(height: 300)
        .clipShape(RoundedRectangle(cornerRadius: 26, style: .continuous))
        .environment(\.colorScheme, .dark)
        .accessibilityElement(children: .contain)
    }

    private var eyebrow: String {
        guard let current = app.current else { return "NEW BUILD" }
        let when = current.publishedAt.formatted(.relative(presentation: .named))
        return "NEW BUILD · \(when.uppercased())"
    }

    /// The release notes' first sentence, without a list bullet.
    private var headline: String? {
        guard
            let line = app.current?.notes
                .split(whereSeparator: \.isNewline)
                .map({ $0.trimmingCharacters(in: .whitespaces.union(["•", "-", "*"])) })
                .first(where: { !$0.isEmpty })
        else { return nil }
        guard let end = line.range(of: ". ") else { return line }
        return String(line[..<end.lowerBound]) + "."
    }

    @ViewBuilder private var background: some View {
        let average =
            artwork.flatMap(UIImage.init(data:))?.averageColor ?? UIColor(white: 0.32, alpha: 1)
        let (hue, saturation, brightness) = Self.components(average)
        if (0.1...0.2).contains(hue), saturation > 0.4 {
            ZStack {
                Color.pkgInk
                RadialGradient(
                    colors: [Color(uiColor: average).opacity(0.5), .clear],
                    center: UnitPoint(x: 0.82, y: 0.2),
                    startRadius: 0,
                    endRadius: 300
                )
            }
        } else {
            let saturated = min(saturation * 1.1, 0.9)
            let top = min(brightness, 0.78)
            LinearGradient(
                colors: [
                    Color(hue: hue, saturation: saturated, brightness: top),
                    // On paper a deep shadow turns brown; a lighter one keeps the app's hue.
                    Color(
                        hue: hue,
                        saturation: saturated,
                        brightness: top * (colorScheme == .light ? 0.72 : 0.5)
                    ),
                ],
                startPoint: .topTrailing,
                endPoint: .bottomLeading
            )
        }
    }

    private static func components(_ color: UIColor) -> (CGFloat, CGFloat, CGFloat) {
        var hue: CGFloat = 0
        var saturation: CGFloat = 0
        var brightness: CGFloat = 0
        color.getHue(&hue, saturation: &saturation, brightness: &brightness, alpha: nil)
        return (hue, saturation, brightness)
    }
}
