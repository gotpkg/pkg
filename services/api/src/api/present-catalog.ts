import type { App, Artifact, PreflightVerdict } from "@gotpkg/server-core";

import type {
    App as WireApp,
    Artifact as WireArtifact,
    PreflightVerdict as WireVerdict,
} from "./generated/types.gen";

export function presentArtifact(artifact: Artifact): WireArtifact {
    return {
        ...artifact,
        supportedDevices: [...artifact.supportedDevices],
        compatibilityChanges: [...artifact.compatibilityChanges],
        provisionedDevices:
            artifact.provisionedDevices === null ? null : [...artifact.provisionedDevices],
        profileExpiresAt: artifact.profileExpiresAt.toISOString(),
        publishedAt: artifact.publishedAt.toISOString(),
        withdrawnAt: artifact.withdrawnAt?.toISOString() ?? null,
        reprovisionedAt: artifact.reprovisionedAt?.toISOString() ?? null,
        presenceSchemeInspectedAt: artifact.presenceSchemeInspectedAt?.toISOString() ?? null,
    };
}

export function presentApp(origin: string, app: App): WireApp {
    const { lastRequest, lastReport, updateAvailable } = app.caller;
    return {
        id: app.id,
        teamId: app.teamId,
        bundleId: app.bundleId,
        name: app.name,
        description: app.description,
        artworkUrl:
            app.artworkVersion === null
                ? null
                : `${origin}/api/apps/${encodeURIComponent(app.id)}/artwork?v=${encodeURIComponent(app.artworkVersion)}`,
        current: app.current === null ? null : presentArtifact(app.current),
        newestRelease: app.newestRelease,
        groups: app.groups,
        caller: {
            lastRequest:
                lastRequest === null
                    ? null
                    : {
                          artifactId: lastRequest.artifactId,
                          requestedAt: lastRequest.requestedAt.toISOString(),
                      },
            lastReport:
                lastReport === null
                    ? null
                    : {
                          version: lastReport.version,
                          build: lastReport.build,
                          lastSeenAt: lastReport.lastSeenAt.toISOString(),
                      },
            updateAvailable,
        },
        updatedAt: app.updatedAt.toISOString(),
        presenceScheme: app.presenceScheme,
        allReleasesHavePresenceScheme: app.allReleasesHavePresenceScheme,
    };
}

export function presentPreflight(verdict: PreflightVerdict): WireVerdict {
    return {
        ...verdict,
        compatibilityChanges: [...verdict.compatibilityChanges],
        problems: [...verdict.problems],
    };
}
