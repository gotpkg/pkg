import Foundation
import Testing

@testable import AppleToolsCore

@Suite("Simulator selection")
struct SimulatorTests {
    let runtimes = Data(
        """
        {"runtimes": [
          {"identifier": "com.apple.CoreSimulator.SimRuntime.iOS-27-0", "buildversion": "24A5408d",
           "bundlePath": "/beta/iOS 27.0.simruntime", "isAvailable": true, "version": "27.0"},
          {"identifier": "com.apple.CoreSimulator.SimRuntime.iOS-27-0", "buildversion": "24A434",
           "bundlePath": "/release/iOS 27.0.simruntime", "isAvailable": true, "version": "27.0"},
          {"identifier": "com.apple.CoreSimulator.SimRuntime.iOS-27-2", "buildversion": "24B8117",
           "bundlePath": "/release/iOS 27.2.simruntime", "isAvailable": false, "version": "27.2"}
        ]}
        """.utf8
    )

    let devices = Data(
        """
        {"devices": {
          "com.apple.CoreSimulator.SimRuntime.iOS-27-0": [
            {"udid": "A", "name": "iPhone 17", "state": "Booted", "isAvailable": true},
            {"udid": "B", "name": "pkg iPhone 17 (24A434)", "state": "Shutdown", "isAvailable": true}
          ],
          "com.apple.CoreSimulator.SimRuntime.iOS-27-2": [
            {"udid": "C", "name": "pkg iPhone 17 (24A434)", "state": "Shutdown", "isAvailable": true}
          ]
        }}
        """.utf8
    )

    @Test("a runtime is chosen by its exact build, among builds of the same version")
    func runtimeByBuild() throws {
        let runtime = try #require(try Simulators.runtime(build: "24A434", in: runtimes))
        #expect(runtime.bundlePath == "/release/iOS 27.0.simruntime")
        #expect(try Simulators.runtime(build: "24A999", in: runtimes) == nil)
    }

    @Test("an unavailable runtime is never chosen")
    func unavailableRuntime() throws {
        #expect(try Simulators.runtime(build: "24B8117", in: runtimes) == nil)
    }

    @Test("the tool's own device is found by name on the runtime's identifier only")
    func deviceByName() throws {
        let runtime = try #require(try Simulators.runtime(build: "24A434", in: runtimes))
        let name = Simulators.deviceName(deviceType: "iPhone 17", build: runtime.buildversion)
        #expect(name == "pkg iPhone 17 (24A434)")
        let device = try Simulators.device(named: name, on: runtime, in: devices)
        #expect(device?.udid == "B")
    }
}

@Suite("Nullable schemas for the Swift generator")
struct NullableSchemaTests {
    func rewritten(_ json: String) throws -> [String: Any] {
        let data = try NullableSchemas.rewrite(Data(json.utf8))
        return try #require(try JSONSerialization.jsonObject(with: data) as? [String: Any])
    }

    func schema(_ document: [String: Any], _ name: String) throws -> [String: Any] {
        let components = try #require(document["components"] as? [String: Any])
        let schemas = try #require(components["schemas"] as? [String: Any])
        return try #require(schemas[name] as? [String: Any])
    }

    @Test("a reference or null becomes an optional reference")
    func nullableReference() throws {
        let document = try rewritten(
            """
            {"components": {"schemas": {"X": {"type": "object", "required": ["a", "b"],
              "properties": {
                "a": {"oneOf": [{"$ref": "#/components/schemas/Y"}, {"type": "null"}],
                      "description": "A or nothing."},
                "b": {"type": "string"}
              }}}}}
            """
        )
        let x = try schema(document, "X")
        let properties = try #require(x["properties"] as? [String: Any])
        let a = try #require(properties["a"] as? [String: Any])
        #expect(a["$ref"] as? String == "#/components/schemas/Y")
        #expect(a["oneOf"] == nil)
        #expect(x["required"] as? [String] == ["b"])
    }

    @Test("anyOf with null and inline objects with null are rewritten the same way")
    func anyOfAndInline() throws {
        let document = try rewritten(
            """
            {"components": {"schemas": {"X": {"type": "object", "required": ["a"],
              "properties": {
                "a": {"anyOf": [{"type": "null"},
                  {"type": "object", "required": ["c"], "properties": {"c": {
                    "oneOf": [{"$ref": "#/components/schemas/Z"}, {"type": "null"}]}}}]}
              }}}}}
            """
        )
        let x = try schema(document, "X")
        let a = try #require((x["properties"] as? [String: Any])?["a"] as? [String: Any])
        #expect(a["type"] as? String == "object")
        #expect(x["required"] as? [String] == [])
        #expect(a["required"] as? [String] == [])
        let c = try #require((a["properties"] as? [String: Any])?["c"] as? [String: Any])
        #expect(c["$ref"] as? String == "#/components/schemas/Z")
    }

    @Test("other compositions and type arrays are left alone")
    func untouched() throws {
        let document = try rewritten(
            """
            {"components": {"schemas": {"X": {"type": "object", "required": ["a", "t"],
              "properties": {
                "a": {"oneOf": [{"$ref": "#/components/schemas/Y"}, {"$ref": "#/components/schemas/Z"}]},
                "t": {"type": ["string", "null"]}
              }}}}}
            """
        )
        let x = try schema(document, "X")
        let a = try #require((x["properties"] as? [String: Any])?["a"] as? [String: Any])
        #expect((a["oneOf"] as? [Any])?.count == 2)
        #expect(x["required"] as? [String] == ["a", "t"])
    }
}
