struct CheckRequest: Encodable, Sendable {
    let teamId: String
    let bundleId: String
    let version: String
    let build: String
    let osVersion: String
}

struct GrantRequest: Encodable, Sendable {
    let teamId: String
    let bundleId: String
    let artifactId: String
}

struct LaunchReport: Codable, Equatable, Sendable {
    let installationId: String
    let teamId: String
    let bundleId: String
    let version: String
    let build: String
    let osVersion: String
}
