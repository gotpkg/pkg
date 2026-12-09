/// A parsed JSON value. Numbers keep their source text so callers choose how to interpret them.
enum JSONValue: Equatable, Sendable {
    case array([JSONValue])
    case bool(Bool)
    case null
    case number(String)
    case object([String: JSONValue])
    case string(String)
}
