import Foundation

/// Prepares the pkg server's OpenAPI document for Swift OpenAPI Generator.
///
/// The document spells "an X, or null" as `oneOf` (or `anyOf`) of X and `{"type": "null"}`, which
/// is correct OpenAPI 3.1. Generator 1.14 cannot represent the null branch and silently drops the
/// whole property. For the Swift build only, such a property becomes plain X and leaves its
/// object's `required` list, so the generated property is optional and decodes `null` as `nil`.
public enum NullableSchemas {
    public struct InvalidDocument: Error, CustomStringConvertible {
        public var description: String { "the OpenAPI document is not a JSON object" }
    }

    /// The rewritten document as JSON with sorted keys.
    public static func rewrite(_ document: Data) throws -> Data {
        guard let root = try JSONSerialization.jsonObject(with: document) as? [String: Any] else {
            throw InvalidDocument()
        }
        return try JSONSerialization.data(
            withJSONObject: rewritten(root),
            options: [.sortedKeys, .prettyPrinted]
        )
    }

    private static func rewritten(_ value: Any) -> Any {
        switch value {
        case let object as [String: Any]: rewritten(object)
        case let array as [Any]: array.map(rewritten)
        default: value
        }
    }

    private static func rewritten(_ object: [String: Any]) -> [String: Any] {
        var object = object.mapValues(rewritten)
        guard var properties = object["properties"] as? [String: Any] else { return object }
        var optional: Set<String> = []
        for (name, schema) in properties {
            guard let schema = schema as? [String: Any], let value = nonNullBranch(of: schema)
            else { continue }
            properties[name] = value
            optional.insert(name)
        }
        object["properties"] = properties
        if let required = object["required"] as? [String] {
            object["required"] = required.filter { !optional.contains($0) }
        }
        return object
    }

    /// The other branch of a two-branch `oneOf`/`anyOf` whose one branch is `{"type": "null"}`.
    private static func nonNullBranch(of schema: [String: Any]) -> [String: Any]? {
        for key in ["oneOf", "anyOf"] {
            guard let branches = schema[key] as? [[String: Any]], branches.count == 2 else {
                continue
            }
            let others = branches.filter { $0["type"] as? String != "null" }
            if others.count == 1 { return others[0] }
        }
        return nil
    }
}
