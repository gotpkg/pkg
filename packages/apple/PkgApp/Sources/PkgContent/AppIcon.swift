import DesignSystem
import SwiftUI
import UIKit

/// An app's artwork as the Home Screen shows it: the icon's continuous-corner shape with a faint
/// rim of light, or SpringBoard's blank icon when the app has none.
public struct AppIcon: View {
    let artwork: Data?
    let side: CGFloat

    public init(_ artwork: Data?, side: CGFloat) {
        self.artwork = artwork
        self.side = side
    }

    /// The Home Screen's icon mask, measured from iOS 27's: continuous corners of 23.5% of the
    /// side.
    private var shape: RoundedRectangle {
        RoundedRectangle(cornerRadius: side * 0.235, style: .continuous)
    }

    public var body: some View {
        Group {
            if let artwork, let image = UIImage(data: artwork) {
                Image(uiImage: image)
                    .resizable()
                    .interpolation(.high)
                    .antialiased(true)
                    .aspectRatio(contentMode: .fill)
            } else {
                BlankIcon()
            }
        }
        .frame(width: side, height: side)
        .clipShape(shape)
        .overlay(
            shape.strokeBorder(
                LinearGradient(
                    colors: [.white.opacity(0.18), .white.opacity(0.02), .white.opacity(0.08)],
                    startPoint: .topLeading,
                    endPoint: .bottomTrailing
                ),
                lineWidth: max(0.5, side / 120)
            )
            .blendMode(.plusLighter)
        )
        .accessibilityHidden(true)
    }
}

/// SpringBoard's icon for an app without one: a blank tile with Apple's icon grid on it.
struct BlankIcon: View {
    @Environment(\.colorScheme) private var colorScheme

    var body: some View {
        let dark = colorScheme == .dark
        ZStack {
            LinearGradient(
                colors: dark
                    ? [Color(white: 0.30), Color(white: 0.22)]
                    : [Color(white: 1), Color(white: 0.9)],
                startPoint: .top,
                endPoint: .bottom
            )
            Canvas { context, size in
                let side = size.width
                let rect = CGRect(origin: .zero, size: size)
                func centered(_ width: CGFloat, _ height: CGFloat) -> CGRect {
                    CGRect(
                        x: (side - width) / 2,
                        y: (side - height) / 2,
                        width: width,
                        height: height
                    )
                }
                var grid = Path()
                grid.move(to: .zero)
                grid.addLine(to: CGPoint(x: side, y: side))
                grid.move(to: CGPoint(x: side, y: 0))
                grid.addLine(to: CGPoint(x: 0, y: side))
                grid.move(to: CGPoint(x: side / 2, y: 0))
                grid.addLine(to: CGPoint(x: side / 2, y: side))
                grid.move(to: CGPoint(x: 0, y: side / 2))
                grid.addLine(to: CGPoint(x: side, y: side / 2))
                grid.addEllipse(in: centered(side * 0.81, side * 0.81))
                grid.addEllipse(in: centered(side * 0.375, side * 0.375))
                grid.addRect(centered(side * 0.645, side * 0.645))
                grid.addRect(centered(side * 0.81, side * 0.543))
                grid.addRect(centered(side * 0.543, side * 0.81))
                context.clip(to: Path(rect))
                context.stroke(
                    grid,
                    with: .color(dark ? Color(white: 0.42) : Color(white: 0.78)),
                    lineWidth: max(0.5, side / 140)
                )
            }
        }
    }
}

extension UIImage {
    /// The artwork's average color, for tinting what surrounds it.
    public var averageColor: UIColor? {
        guard let cgImage else { return nil }
        var pixel = [UInt8](repeating: 0, count: 4)
        guard
            let context = CGContext(
                data: &pixel,
                width: 1,
                height: 1,
                bitsPerComponent: 8,
                bytesPerRow: 4,
                space: CGColorSpaceCreateDeviceRGB(),
                bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue
            )
        else { return nil }
        context.interpolationQuality = .medium
        context.draw(cgImage, in: CGRect(x: 0, y: 0, width: 1, height: 1))
        return UIColor(
            red: CGFloat(pixel[0]) / 255,
            green: CGFloat(pixel[1]) / 255,
            blue: CGFloat(pixel[2]) / 255,
            alpha: 1
        )
    }
}
