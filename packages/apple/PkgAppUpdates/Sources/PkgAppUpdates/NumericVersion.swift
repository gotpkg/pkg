/// A version or build value of one to three dot-separated non-negative integers, compared numerically with missing
/// components treated as zero.
struct NumericVersion: Comparable, Sendable {
    private let components: [Int]

    init?(_ text: String) {
        let parts = text.split(separator: ".", omittingEmptySubsequences: false)
        guard (1...3).contains(parts.count) else {
            return nil
        }
        var components: [Int] = []
        for part in parts {
            guard !part.isEmpty, part.allSatisfy(\.isASCII), part.allSatisfy(\.isNumber),
                let component = Int(part)
            else {
                return nil
            }
            components.append(component)
        }
        self.components = components + Array(repeating: 0, count: 3 - components.count)
    }

    init(major: Int, minor: Int, patch: Int) {
        components = [major, minor, patch]
    }

    static func < (lhs: NumericVersion, rhs: NumericVersion) -> Bool {
        lhs.components.lexicographicallyPrecedes(rhs.components)
    }
}
