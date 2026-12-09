import DesignSystem
import SwiftUI
import UIKit

/// An app's artwork in the iOS icon shape, or a parcel glyph while it has none.
public struct AppIcon: View {
    let artwork: Data?
    let side: CGFloat

    public init(_ artwork: Data?, side: CGFloat) {
        self.artwork = artwork
        self.side = side
    }

    public var body: some View {
        let shape = RoundedRectangle(cornerRadius: side * 0.225, style: .continuous)
        Group {
            if let artwork, let image = UIImage(data: artwork) {
                Image(uiImage: image).resizable().interpolation(.high).scaledToFill()
            } else {
                ZStack {
                    Color.pkgFill
                    Image(systemName: "shippingbox.fill")
                        .font(.system(size: side * 0.4, weight: .medium))
                        .foregroundStyle(Color.pkgTertiaryLabel)
                }
            }
        }
        .frame(width: side, height: side)
        .clipShape(shape)
        .overlay(shape.strokeBorder(Color.primary.opacity(0.1), lineWidth: 0.5))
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
