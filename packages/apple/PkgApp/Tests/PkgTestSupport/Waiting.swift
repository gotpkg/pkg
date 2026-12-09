/// Lets the main actor run until `condition` holds, or about two seconds pass. Callers then
/// `#expect` the condition, so a timeout fails with a useful message rather than hanging.
@MainActor
public func wait(until condition: @MainActor () -> Bool) async {
    for _ in 0..<400 where !condition() {
        try? await Task.sleep(for: .milliseconds(5))
    }
}
