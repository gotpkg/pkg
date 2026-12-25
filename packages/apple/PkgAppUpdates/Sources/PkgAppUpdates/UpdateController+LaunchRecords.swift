import Foundation

extension UpdateController {
    /// Writes a fresh local launch record for the server whose origin is known, whether or not it can be reached.
    func recordLaunch() async {
        let launchedAt = service.clock.now
        guard let origin = await service.knownOrigin() else { return }
        let record = LocalLaunchRecord(
            id: UUID(),
            origin: origin.url,
            teamIdentifier: configuration.teamIdentifier,
            bundleIdentifier: runningBuild.bundleIdentifier,
            version: runningBuild.version,
            build: runningBuild.build,
            launchedAt: launchedAt,
            presenceScheme: runningBuild.presenceScheme
        )
        await launchRecordStore.write(record, accessGroup: configuration.keychainAccessGroup)
    }
}
