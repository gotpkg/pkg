import CoreGraphics

/// The square a person chose from an upright photo, and the size pkg uploads it at.
public struct ProfileImageCrop: Equatable, Sendable {
    /// The server's limits: at most 1024 by 1024 pixels and 2,000,000 bytes.
    public static let maximumSide = 1024
    public static let maximumBytes = 2_000_000

    /// The chosen square in the upright image's pixels, inside the image.
    public let rect: CGRect

    /// The square a crop frame of `frameSide` points shows, when the image is drawn at `scale`
    /// points per pixel and the frame's top-left corner sits at `frameOrigin` in the image's
    /// drawn coordinates. The square is moved and shrunk as needed to lie inside the image.
    public init(imageSize: CGSize, frameOrigin: CGPoint, frameSide: CGFloat, scale: CGFloat) {
        let side = min(frameSide / scale, imageSize.width, imageSize.height).rounded(.down)
        let x = min(max(frameOrigin.x / scale, 0), imageSize.width - side).rounded(.down)
        let y = min(max(frameOrigin.y / scale, 0), imageSize.height - side).rounded(.down)
        rect = CGRect(x: x, y: y, width: side, height: side)
    }

    /// The largest centered square of an image of `imageSize`.
    public static func centered(in imageSize: CGSize) -> Self {
        let side = min(imageSize.width, imageSize.height)
        return Self(
            imageSize: imageSize,
            frameOrigin: CGPoint(x: (imageSize.width - side) / 2, y: (imageSize.height - side) / 2),
            frameSide: side,
            scale: 1
        )
    }

    /// The uploaded side in pixels: the chosen square's, at most ``maximumSide``.
    public var outputSide: Int {
        max(1, min(Int(rect.width), Self.maximumSide))
    }
}
