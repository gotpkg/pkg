import Foundation
import Testing

@testable import PkgAppUpdates

@Suite("Strict JSON parsing")
struct JSONParserTests {
    @Test("Parses every value type and keeps numbers as written")
    func parsesValues() throws {
        let value = try JSONParser.parse(
            Data(#"{"a":[true,false,null],"b":"x\u00e9\ud83d\ude00\n","c":-1.5e3}"#.utf8)
        )
        #expect(
            value
                == .object([
                    "a": .array([.bool(true), .bool(false), .null]),
                    "b": .string("xé😀\n"),
                    "c": .number("-1.5e3"),
                ])
        )
    }

    @Test(
        "Rejects duplicate member names at any depth",
        arguments: [
            #"{"outcome":"up-to-date","outcome":"available"}"#,
            #"{"release":{"version":"1","version":"2"}}"#,
            #"[{"a":1},{"b":1,"b":2}]"#,
            #"{"a\u0062":1,"ab":2}"#,
        ]
    )
    func rejectsDuplicateMembers(json: String) {
        #expect(throws: JSONParser.Failure.self) { try JSONParser.parse(Data(json.utf8)) }
    }

    @Test(
        "Rejects malformed documents",
        arguments: [
            "", "{", "{\"a\":1,}", "[1,]", "{'a':1}", "{\"a\":01}", "{\"a\":1} x", "\u{FEFF}{}",
            "{\"a\":\"\u{01}\"}",
            "{\"a\":\"\\ud800\"}", "{\"a\":\"\\x\"}", "{\"a\":tru}", "NaN", "{\"a\":.5}",
            "{\"a\":1.}",
        ]
    )
    func rejectsMalformed(json: String) {
        #expect(throws: JSONParser.Failure.self) { try JSONParser.parse(Data(json.utf8)) }
    }

    @Test("Rejects invalid UTF-8 and excessive nesting")
    func rejectsInvalidEncodingAndDepth() {
        #expect(throws: JSONParser.Failure.self) { try JSONParser.parse(Data([0x22, 0xFF, 0x22])) }
        let deep = String(repeating: "[", count: 40) + String(repeating: "]", count: 40)
        #expect(throws: JSONParser.Failure.self) { try JSONParser.parse(Data(deep.utf8)) }
    }
}
