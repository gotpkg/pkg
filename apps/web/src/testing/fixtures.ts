import type { App, Artifact } from "../api/generated";

/** A published build as the API describes it; tests override what they check. */
export function artifactFixture(overrides: Partial<Artifact> = {}): Artifact {
    return {
        id: "artifact-1",
        appId: "app-1",
        version: "1.4",
        build: "1765432100",
        sha256: "a".repeat(64),
        size: 48_300_000,
        minimumOS: "17.0",
        supportedDevices: ["iphone"],
        signingMode: "development",
        profileExpiresAt: "2027-06-01T12:00:00.000Z",
        publishedAt: "2026-12-01T09:30:00.000Z",
        withdrawnAt: null,
        state: "available",
        current: true,
        notes: "Faster photo sync.",
        compatibility: {
            icloudContainers: [],
            icloudEnvironment: null,
            apsEnvironment: null,
            appGroups: [],
            keychainAccessGroups: [],
            associatedDomains: [],
        },
        compatibilityChanges: [],
        provisionedDevices: null,
        ...overrides,
    };
}

export function appFixture(overrides: Partial<App> = {}): App {
    return {
        id: "app-1",
        teamId: "ABCDE12345",
        bundleId: "com.example.boxie",
        name: "Boxie",
        description: "Shared photo boxes",
        artworkUrl: null,
        current: artifactFixture(),
        newestRelease: { version: "1.4", build: "1765432100" },
        caller: { lastRequest: null, lastReport: null, updateAvailable: false },
        updatedAt: "2026-12-01T09:30:00.000Z",
        ...overrides,
    };
}
