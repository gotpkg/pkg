import Foundation

@testable import PkgAppUpdates

final class StubCredentialSource: UpdateCredentialSource, @unchecked Sendable {
    private let lock = NSLock()
    private var current: SharedItemLookup

    init(_ lookup: SharedItemLookup) {
        current = lookup
    }

    var lookup: SharedItemLookup {
        get { lock.withLock { current } }
        set { lock.withLock { current = newValue } }
    }

    func sharedItem(accessGroup: String) async -> SharedItemLookup {
        lookup
    }
}

/// Keeps every local launch record the controller writes, in order, with the access group it named.
final class RecordingLaunchRecordStore: LocalLaunchRecordStoring, @unchecked Sendable {
    struct Write {
        let record: LocalLaunchRecord
        let accessGroup: String
    }

    let written = EventCounter()
    private let lock = NSLock()
    private var entries: [Write] = []

    var writes: [Write] {
        lock.withLock { entries }
    }

    var records: [LocalLaunchRecord] {
        writes.map(\.record)
    }

    func write(_ record: LocalLaunchRecord, accessGroup: String) async {
        lock.withLock { entries.append(Write(record: record, accessGroup: accessGroup)) }
        written.increment()
    }
}

@MainActor
final class RecordingInstallationHandler: InstallationHandling {
    var acceptsURLs = true
    var onOpen: (@MainActor (URL) -> Void)?
    private(set) var openedURLs: [URL] = []

    func open(_ url: URL) async -> Bool {
        openedURLs.append(url)
        onOpen?(url)
        return acceptsURLs
    }
}

@MainActor
final class StubActivity: AppActivityObserving {
    private var handler: (@MainActor (Bool) -> Void)?
    private let initiallyActive: Bool

    init(initiallyActive: Bool = false) {
        self.initiallyActive = initiallyActive
    }

    func observeActivity(_ handler: @escaping @MainActor (Bool) -> Void) {
        self.handler = handler
        handler(initiallyActive)
    }

    func set(active: Bool) {
        handler?(active)
    }
}

/// A defaults database private to one test, standing in for the app's container.
final class DefaultsSuite: @unchecked Sendable {
    let defaults: UserDefaults
    private let name = "PkgAppUpdatesTests.\(UUID().uuidString)"

    init() {
        defaults = UserDefaults(suiteName: name)!
    }

    deinit {
        defaults.removePersistentDomain(forName: name)
    }
}
