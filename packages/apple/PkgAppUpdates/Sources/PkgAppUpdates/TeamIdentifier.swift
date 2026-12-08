enum TeamIdentifier {
    static func prefix(ofAccessGroup accessGroup: String) -> String? {
        let parts = accessGroup.split(
            separator: ".",
            maxSplits: 1,
            omittingEmptySubsequences: false
        )
        guard parts.count == 2, !parts[1].isEmpty, isTeamIdentifier(parts[0]) else {
            return nil
        }
        return String(parts[0])
    }

    private static func isTeamIdentifier(_ candidate: Substring) -> Bool {
        candidate.count == 10
            && candidate.allSatisfy { $0.isASCII && ($0.isUppercase || $0.isNumber) }
    }
}
