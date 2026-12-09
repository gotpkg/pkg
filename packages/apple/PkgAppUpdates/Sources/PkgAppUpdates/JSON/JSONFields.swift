import Foundation

/// Typed access to the members of a JSON object. Every accessor fails when a member is missing or has another
/// type; unknown members are ignored.
struct JSONFields {
    struct Mismatch: Error {}

    private let members: [String: JSONValue]

    init(_ value: JSONValue) throws(Mismatch) {
        guard case .object(let members) = value else { throw Mismatch() }
        self.members = members
    }

    init(parsing data: Data) throws(Mismatch) {
        let value: JSONValue
        do {
            value = try JSONParser.parse(data)
        } catch {
            throw Mismatch()
        }
        try self.init(value)
    }

    func bool(_ name: String) throws(Mismatch) -> Bool {
        guard case .bool(let value) = try member(name) else { throw Mismatch() }
        return value
    }

    func date(_ name: String) throws(Mismatch) -> Date {
        guard let date = InternetDate.parse(try string(name)) else { throw Mismatch() }
        return date
    }

    func positiveInteger(_ name: String) throws(Mismatch) -> Int {
        guard case .number(let lexeme) = try member(name), let value = Int(lexeme), value > 0 else {
            throw Mismatch()
        }
        return value
    }

    func nullableObject(_ name: String) throws(Mismatch) -> JSONFields? {
        let value = try member(name)
        return value == .null ? nil : try JSONFields(value)
    }

    func nullableString(_ name: String) throws(Mismatch) -> String? {
        switch try member(name) {
        case .null: return nil
        case .string(let value): return value
        default: throw Mismatch()
        }
    }

    func string(_ name: String) throws(Mismatch) -> String {
        guard case .string(let value) = try member(name) else { throw Mismatch() }
        return value
    }

    private func member(_ name: String) throws(Mismatch) -> JSONValue {
        guard let value = members[name] else { throw Mismatch() }
        return value
    }
}
