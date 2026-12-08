import DesignSystem
import StoreDomain
import StoreFeature
import SwiftUI

/// One build's facts: version and build, when it was published, its size, how it is signed,
/// the iOS it needs, when its profile expires, and what changed.
public struct ReleaseSummary: View {
    let artifact: Artifact
    let installability: Installability

    public init(artifact: Artifact, installability: Installability) {
        self.artifact = artifact
        self.installability = installability
    }

    public var body: some View {
        VStack(alignment: .leading, spacing: Spacing.standard) {
            Text("Version \(artifact.version) (\(artifact.build))").font(.headline)
            Grid(
                alignment: .leading,
                horizontalSpacing: Spacing.relaxed,
                verticalSpacing: Spacing.tight
            ) {
                fact(
                    "Published",
                    artifact.publishedAt.formatted(date: .abbreviated, time: .shortened)
                )
                fact("Size", artifact.size.formatted(.byteCount(style: .file)))
                fact("Signing", StoreCopy.signingMode(artifact.signingMode))
                fact("Requires", "iOS \(artifact.minimumOS) or later")
                fact(
                    "Profile expires",
                    artifact.profileExpiresAt.formatted(date: .abbreviated, time: .omitted)
                )
            }
            .font(.subheadline)
            if let reason = StoreCopy.installability(installability) {
                Label(reason, systemImage: "exclamationmark.triangle").foregroundStyle(.orange)
            }
            ForEach(Array(artifact.compatibilityChanges.enumerated()), id: \.offset) { _, change in
                Label(StoreCopy.compatibility(change), systemImage: "arrow.triangle.2.circlepath")
                    .foregroundStyle(.orange)
            }
            if !artifact.notes.isEmpty {
                Text(artifact.notes).font(.body)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    private func fact(_ name: LocalizedStringKey, _ value: String) -> some View {
        GridRow {
            Text(name).foregroundStyle(.secondary)
            Text(value)
        }
    }
}

/// What the store knows about the member and one app: their latest request and the newest build
/// that reported running. A request is never shown as an installation.
public struct CallerStateSummary: View {
    let caller: CallerAppState

    public init(caller: CallerAppState) {
        self.caller = caller
    }

    public var body: some View {
        VStack(alignment: .leading, spacing: Spacing.tight) {
            if let report = caller.lastReport {
                Label(
                    "Version \(report.version) (\(report.build)) ran \(report.lastSeenAt.formatted(.relative(presentation: .named)))",
                    systemImage: "checkmark.circle"
                )
            }
            if caller.updateAvailable {
                Label("Update available", systemImage: "arrow.down.circle").foregroundStyle(.tint)
            }
            if let request = caller.lastRequest {
                Label(
                    "Requested \(request.requestedAt.formatted(.relative(presentation: .named)))",
                    systemImage: "clock"
                )
                .foregroundStyle(.secondary)
            }
        }
        .font(.subheadline)
        .frame(maxWidth: .infinity, alignment: .leading)
    }
}
