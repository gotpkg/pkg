import CoreGraphics
import Foundation
import ImageIO
import StoreDomain
import StoreFeature
import UniformTypeIdentifiers

/// Decodes photos with ImageIO, drawing their orientation into the pixels, and encodes a
/// cropped square as a metadata-free JPEG within the store's limits.
public struct ImageIOProfileImageEncoder: ProfileImageEncoding {
    /// The largest side a decoded photo keeps, so cropping never holds a full camera image.
    static let decodingSide = 4096
    /// JPEG qualities tried in order until the image fits.
    static let qualities: [Double] = [0.9, 0.8, 0.7, 0.6, 0.5, 0.4]

    public enum Failure: Error, Equatable, Sendable {
        /// iOS could not read the photo.
        case unreadable
        /// Even the lowest quality is larger than the store accepts.
        case tooLarge
    }

    public init() {}

    public func uprightImage(from data: Data) throws -> CGImage {
        let options: [CFString: Any] = [
            kCGImageSourceCreateThumbnailFromImageAlways: true,
            kCGImageSourceCreateThumbnailWithTransform: true,
            kCGImageSourceThumbnailMaxPixelSize: Self.decodingSide,
            kCGImageSourceShouldCacheImmediately: true,
        ]
        guard let source = CGImageSourceCreateWithData(data as CFData, nil),
            let image = CGImageSourceCreateThumbnailAtIndex(source, 0, options as CFDictionary)
        else { throw Failure.unreadable }
        return image
    }

    public func jpeg(of image: CGImage, cropping crop: ProfileImageCrop) throws -> Data {
        guard let square = image.cropping(to: crop.rect) else { throw Failure.unreadable }
        let scaled = try Self.scaled(square, to: crop.outputSide)
        for quality in Self.qualities {
            let data = try Self.jpeg(scaled, quality: quality)
            if data.count <= ProfileImageCrop.maximumBytes { return data }
        }
        throw Failure.tooLarge
    }

    private static func scaled(_ image: CGImage, to side: Int) throws -> CGImage {
        guard
            let context = CGContext(
                data: nil,
                width: side,
                height: side,
                bitsPerComponent: 8,
                bytesPerRow: 0,
                space: CGColorSpace(name: CGColorSpace.sRGB)!,
                bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue
            )
        else { throw Failure.unreadable }
        context.interpolationQuality = .high
        context.draw(image, in: CGRect(x: 0, y: 0, width: side, height: side))
        guard let scaled = context.makeImage() else { throw Failure.unreadable }
        return scaled
    }

    /// Only the pixels and the compression quality: no orientation, location or other metadata.
    private static func jpeg(_ image: CGImage, quality: Double) throws -> Data {
        let data = NSMutableData()
        guard
            let destination = CGImageDestinationCreateWithData(
                data,
                UTType.jpeg.identifier as CFString,
                1,
                nil
            )
        else { throw Failure.unreadable }
        CGImageDestinationAddImage(
            destination,
            image,
            [kCGImageDestinationLossyCompressionQuality: quality] as CFDictionary
        )
        guard CGImageDestinationFinalize(destination) else { throw Failure.unreadable }
        return data as Data
    }
}
