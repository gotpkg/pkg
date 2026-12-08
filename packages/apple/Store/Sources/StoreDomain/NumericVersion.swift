/// A version, build or iOS version: one to three dot-separated non-negative integers, compared
/// numerically with missing components counting as zero. `1.10` is newer than `1.9`, and `2`
/// equals `2.0.0`.
public struct NumericVersion: Comparable, Hashable, Sendable, CustomStringConvertible {
    public let description: String
    private let components: [Int]

    public init?(_ text: String) {
        let parts = text.split(separator: ".", omittingEmptySubsequences: false)
        guard (1...3).contains(parts.count) else { return nil }
        var components: [Int] = []
        for part in parts {
            guard !part.isEmpty, part.allSatisfy(\.isASCII), part.allSatisfy(\.isNumber),
                let value = Int(part)
            else { return nil }
            components.append(value)
        }
        description = text
        self.components = components + Array(repeating: 0, count: 3 - components.count)
    }

    public static func < (lhs: Self, rhs: Self) -> Bool {
        lhs.components.lexicographicallyPrecedes(rhs.components)
    }

    public static func == (lhs: Self, rhs: Self) -> Bool {
        lhs.components == rhs.components
    }

    public func hash(into hasher: inout Hasher) {
        hasher.combine(components)
    }
}
