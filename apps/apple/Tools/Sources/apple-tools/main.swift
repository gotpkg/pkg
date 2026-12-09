import AppleToolsCore
import Foundation

// Run from the repository root through Mise, for example `mise run ios:generate` or
// `mise run ios:test:app`. External tools inherit standard error.

let usage = """
    Usage: apple-tools <command> [options]

    Commands:
      simulator --runtime-build <build> [--device-type <name>]
          Boot this tool's simulator for the iOS runtime with exactly that build (such as
          24A434), creating it the first time, and print its UDID. The device type defaults to
          "iPhone 17". Fails when the build is not installed or the booted device runs another
          build of the same iOS version.
      openapi --input <document> --config <yaml> --output <directory>
          Generate the Swift OpenAPI client from the pkg server's document into <directory>,
          replacing the Swift files there. Fails on any schema the generator would skip.
    """

struct Failure: Error, CustomStringConvertible {
    let description: String
}

/// `--flag value` options after the command name.
struct Options {
    private var values: [String: String] = [:]

    init(_ arguments: ArraySlice<String>) throws {
        var remaining = arguments[...]
        while let argument = remaining.popFirst() {
            guard argument.hasPrefix("--"), let value = remaining.popFirst() else {
                throw Failure(description: "expected --<option> <value>, got \(argument)")
            }
            values[String(argument.dropFirst(2))] = value
        }
    }

    func required(_ name: String) throws -> String {
        guard let value = values[name] else { throw Failure(description: "missing --\(name)") }
        return value
    }

    subscript(_ name: String) -> String? { values[name] }
}

/// Runs `xcrun <arguments>` and returns its standard output and standard error together.
@discardableResult
func xcrun(_ arguments: [String]) throws -> String {
    let process = Process()
    process.executableURL = URL(fileURLWithPath: "/usr/bin/xcrun")
    process.arguments = arguments
    let pipe = Pipe()
    process.standardOutput = pipe
    process.standardError = pipe
    try process.run()
    let output = pipe.fileHandleForReading.readDataToEndOfFile()
    process.waitUntilExit()
    let text = String(decoding: output, as: UTF8.self)
    guard process.terminationStatus == 0 else {
        throw Failure(description: "xcrun \(arguments.joined(separator: " ")) failed:\n\(text)")
    }
    return text
}

func simulator(_ options: Options) throws {
    let build = try options.required("runtime-build")
    let deviceType = options["device-type"] ?? "iPhone 17"
    guard
        let runtime = try Simulators.runtime(
            build: build,
            in: Data(try xcrun(["simctl", "list", "runtimes", "--json"]).utf8)
        )
    else {
        throw Failure(
            description:
                "iOS simulator runtime \(build) is not installed: xcodebuild -downloadPlatform iOS -buildVersion \(build)"
        )
    }
    let name = Simulators.deviceName(deviceType: deviceType, build: build)
    let listing = Data(try xcrun(["simctl", "list", "devices", "--json"]).utf8)
    let udid =
        try Simulators.device(named: name, on: runtime, in: listing)?.udid
        ?? xcrun(["simctl", "create", name, deviceType, runtime.bundlePath])
        .trimmingCharacters(in: .whitespacesAndNewlines)
    try xcrun(["simctl", "bootstatus", udid, "-b"])
    let running = try xcrun(["simctl", "getenv", udid, "SIMULATOR_RUNTIME_BUILD_VERSION"])
        .trimmingCharacters(in: .whitespacesAndNewlines)
    guard running == build else {
        throw Failure(
            description:
                "\(name) booted iOS build \(running), not \(build). Another build of the same iOS version is preferred; remove it with `xcrun simctl runtime delete <identifier>` or pick it with `xcrun simctl runtime match set`."
        )
    }
    print(udid)
}

/// Generates into a scratch directory and replaces the output's Swift files only on success, so
/// a failed run leaves the committed client as it was.
func openapi(_ options: Options) throws {
    let input = URL(fileURLWithPath: try options.required("input"))
    let config = try options.required("config")
    let output = URL(fileURLWithPath: try options.required("output"))
    let files = FileManager.default
    let scratch = files.temporaryDirectory
        .appendingPathComponent("pkg-server-openapi-\(UUID().uuidString)")
    try files.createDirectory(at: scratch, withIntermediateDirectories: true)
    defer { try? files.removeItem(at: scratch) }
    let prepared = scratch.appendingPathComponent("openapi.json")
    let generated = scratch.appendingPathComponent("Generated")
    try NullableSchemas.rewrite(try Data(contentsOf: input)).write(to: prepared)
    let toolsPackage = URL(fileURLWithPath: #filePath)
        .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
    let log = try xcrun([
        "swift", "run", "--quiet", "--package-path", toolsPackage.path, "swift-openapi-generator",
        "generate", "--config", config, "--output-directory", generated.path, prepared.path,
    ])
    let skipped = log.split(separator: "\n").filter { $0.contains("not supported") }
    guard skipped.isEmpty else {
        throw Failure(
            description: "the generator skipped schemas:\n" + skipped.joined(separator: "\n")
        )
    }
    try files.createDirectory(at: output, withIntermediateDirectories: true)
    for file in try files.contentsOfDirectory(atPath: output.path) where file.hasSuffix(".swift") {
        try files.removeItem(at: output.appendingPathComponent(file))
    }
    for file in try files.contentsOfDirectory(atPath: generated.path) {
        try files.moveItem(
            at: generated.appendingPathComponent(file),
            to: output.appendingPathComponent(file)
        )
    }
}

do {
    let arguments = CommandLine.arguments.dropFirst()
    let options = try Options(arguments.dropFirst())
    switch arguments.first {
    case "simulator": try simulator(options)
    case "openapi": try openapi(options)
    default:
        print(usage)
        exit(arguments.first == nil ? 0 : 2)
    }
} catch {
    FileHandle.standardError.write(Data("apple-tools: \(error)\n".utf8))
    exit(1)
}
