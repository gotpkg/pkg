import CryptoKit
import Foundation

enum SHA256Digest {
    /// The lowercase hexadecimal SHA-256 of the text's exact UTF-8 bytes, without Unicode normalization.
    static func hex(of text: String) -> String {
        SHA256.hash(data: Data(text.utf8)).map { String(format: "%02x", $0) }.joined()
    }
}
