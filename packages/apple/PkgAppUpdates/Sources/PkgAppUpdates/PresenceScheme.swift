/// The URL scheme by which pkg detects an app through public iOS APIs: `pkg-` followed by the lowercase hexadecimal
/// SHA-256 of the bundle identifier's exact UTF-8 bytes.
enum PresenceScheme {
    static func scheme(forBundleIdentifier bundleIdentifier: String) -> String {
        "pkg-" + SHA256Digest.hex(of: bundleIdentifier)
    }

    /// The app's presence scheme when it is among the schemes the bundle registers, compared byte for byte.
    static func registered(in schemes: [String], bundleIdentifier: String) -> String? {
        let scheme = scheme(forBundleIdentifier: bundleIdentifier)
        return schemes.contains { $0.utf8.elementsEqual(scheme.utf8) } ? scheme : nil
    }
}
