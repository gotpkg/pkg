import Compression
import SwiftUI
import UIKit

/// SpringBoard's icon for an app without one: the default style's rendition, which the Home Screen
/// also shows in dark mode, or a white tile when iOS doesn't have it where pkg looks.
struct BlankIcon: View {
    var body: some View {
        if let image = SystemBlankIcon.image {
            Image(uiImage: image)
                .resizable()
                .interpolation(.high)
                .aspectRatio(contentMode: .fill)
        } else {
            Color.white
        }
    }
}

/// The blank icon, read from the asset catalog iOS keeps it in rather than copied into pkg. UIKit
/// can't load an icon set from another bundle, so pkg finds the full-size rendition itself: a
/// CTSI header (stored as `ISTC`) naming a 1024-pixel gray-and-alpha bitmap, then a `CELM` block
/// (stored as `MLEC`) of LZFSE-compressed `CBCK` chunks of rows (stored as `KCBC`).
enum SystemBlankIcon {
    static let image: UIImage? = (try? Data(contentsOf: catalogURL, options: .alwaysMapped))
        .flatMap(image(in:))

    private static let side = 1024
    private static let headerLength = 184
    /// The asset catalog's code for LZFSE, not Compression's.
    private static let catalogLZFSE = 4

    /// The Simulator sees the Mac's own `/System`, so there iOS's files are under the runtime's root.
    private static var catalogURL: URL {
        var root = "/"
        #if targetEnvironment(simulator)
        root = ProcessInfo.processInfo.environment["IPHONE_SIMULATOR_ROOT"] ?? root
        #endif
        return URL(filePath: root)
            .appending(path: "System/Library/CoreServices/IconsetResources.bundle/Assets.car")
    }

    static func image(in catalog: Data) -> UIImage? {
        guard let pixels = rendition(in: catalog).flatMap(pixels(of:)),
            let provider = CGDataProvider(data: pixels as CFData),
            let image = CGImage(
                width: side,
                height: side,
                bitsPerComponent: 8,
                bitsPerPixel: 16,
                bytesPerRow: side * 2,
                space: CGColorSpaceCreateDeviceGray(),
                bitmapInfo: CGBitmapInfo(rawValue: CGImageAlphaInfo.premultipliedLast.rawValue),
                provider: provider,
                decode: nil,
                shouldInterpolate: true,
                intent: .defaultIntent
            )
        else { return nil }
        return UIImage(cgImage: image)
    }

    /// The bitmap block of the default 1024-pixel gray-and-alpha rendition.
    private static func rendition(in catalog: Data) -> Data? {
        let marker = Data("ISTC".utf8)
        let name = Data("Icon_1024x1024_Default.png".utf8) + [0]
        var searchStart = catalog.startIndex
        while let found = catalog.range(of: marker, in: searchStart..<catalog.endIndex) {
            let header = found.lowerBound
            searchStart = found.upperBound
            guard header + headerLength <= catalog.endIndex,
                catalog[(header + 24)..<(header + 28)].elementsEqual(" 8AG".utf8),
                word(catalog, header + 12) == side,
                catalog[(header + 40)..<(header + 40 + name.count)].elementsEqual(name),
                let attributes = word(catalog, header + 168),
                let length = word(catalog, header + 180)
            else { continue }
            let start = header + headerLength + attributes
            guard start + length <= catalog.endIndex else { return nil }
            return catalog[start..<(start + length)]
        }
        return nil
    }

    /// The bitmap's rows, two bytes a pixel, when it is LZFSE chunks that add up to the image.
    private static func pixels(of block: Data) -> Data? {
        let start = block.startIndex
        guard block.prefix(4).elementsEqual("MLEC".utf8),
            word(block, start + 8) == catalogLZFSE,
            let count = word(block, start + 12)
        else { return nil }
        let row = side * 2
        var pixels = Data(capacity: row * side)
        var chunk = start + 16
        for _ in 0..<count {
            guard chunk + 20 <= block.endIndex,
                block[chunk..<(chunk + 4)].elementsEqual("KCBC".utf8),
                let rows = word(block, chunk + 12),
                let length = word(block, chunk + 16),
                chunk + 20 + length <= block.endIndex,
                let decoded = lzfse(block[(chunk + 20)..<(chunk + 20 + length)], rows * row)
            else { return nil }
            pixels.append(contentsOf: decoded)
            chunk += 20 + length
        }
        return pixels.count == row * side ? pixels : nil
    }

    private static func lzfse(_ stream: Data, _ expected: Int) -> [UInt8]? {
        // One byte more than expected, so a longer result is told apart from an exact one.
        let output = [UInt8](unsafeUninitializedCapacity: expected + 1) { buffer, count in
            count = stream.withUnsafeBytes { raw in
                guard let destination = buffer.baseAddress,
                    let source = raw.bindMemory(to: UInt8.self).baseAddress
                else { return 0 }
                return compression_decode_buffer(
                    destination,
                    expected + 1,
                    source,
                    raw.count,
                    nil,
                    COMPRESSION_LZFSE
                )
            }
        }
        return output.count == expected ? output : nil
    }

    /// The little-endian 32-bit number at `at`.
    private static func word(_ bytes: Data, _ at: Int) -> Int? {
        guard at >= bytes.startIndex, at + 4 <= bytes.endIndex else { return nil }
        return bytes[at..<(at + 4)].reversed().reduce(0) { $0 << 8 | Int($1) }
    }
}
