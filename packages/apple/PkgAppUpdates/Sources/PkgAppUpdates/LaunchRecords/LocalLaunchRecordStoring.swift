/// Keeps the latest local launch record for each server origin and app identity.
protocol LocalLaunchRecordStoring: Sendable {
    /// Replaces the stored record for the record's origin, team, and bundle identifier.
    func write(_ record: LocalLaunchRecord, accessGroup: String) async
}
