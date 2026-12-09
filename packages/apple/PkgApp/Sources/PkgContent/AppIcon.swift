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
