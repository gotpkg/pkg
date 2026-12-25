import type { ActiveMember } from "../context";
import type { artifacts } from "../db/catalog";
import type { Compatibility, CompatibilityChange } from "../ipa/compatibility";
import type { DeviceFamily, SigningMode } from "../ipa/inspection";

export type ArtifactRow = typeof artifacts.$inferSelect;

/** Only available artifacts are offered for installation. */
export type ArtifactState = "available" | "withdrawn" | "expired";

export interface Artifact {
    readonly id: string;
    readonly appId: string;
    readonly version: string;
    readonly build: string;
    readonly sha256: string;
    readonly size: number;
    readonly minimumOS: string;
    readonly supportedDevices: DeviceFamily[];
    readonly signingMode: SigningMode;
    readonly profileExpiresAt: Date;
    readonly publishedAt: Date;
    readonly withdrawnAt: Date | null;
    readonly state: ArtifactState;
    readonly current: boolean;
    readonly notes: string;
    readonly compatibility: Compatibility;
    /** How it differs from the build that was current when it was published. */
    readonly compatibilityChanges: CompatibilityChange[];
    /** The profile's device identifiers; administrators only, null for everyone else. */
    readonly provisionedDevices: string[] | null;
    /** When re-provisioning last replaced the IPA; null when it never did. */
    readonly reprovisionedAt: Date | null;
    /** The app's presence scheme when the build registers it; null when not, or never inspected. */
    readonly presenceScheme: string | null;
    /** When the server last read the build's URL schemes; null when it never did. */
    readonly presenceSchemeInspectedAt: Date | null;
}

export function artifactState(
    row: Pick<ArtifactRow, "withdrawnAt" | "profileExpiresAt">,
    now: Date,
): ArtifactState {
    if (row.withdrawnAt) return "withdrawn";
    return row.profileExpiresAt <= now ? "expired" : "available";
}

export function presentArtifact(
    row: ArtifactRow,
    context: {
        readonly currentArtifactId: string | null;
        readonly viewer: ActiveMember;
        readonly now: Date;
    },
): Artifact {
    return {
        id: row.id,
        appId: row.appId,
        version: row.version,
        build: row.build,
        sha256: row.sha256,
        size: row.size,
        minimumOS: row.minimumOS,
        supportedDevices: row.supportedDevices,
        signingMode: row.signingMode,
        profileExpiresAt: row.profileExpiresAt,
        publishedAt: row.publishedAt,
        withdrawnAt: row.withdrawnAt,
        state: artifactState(row, context.now),
        current: row.id === context.currentArtifactId,
        notes: row.notes,
        compatibility: row.compatibility,
        compatibilityChanges: row.compatibilityChanges,
        provisionedDevices: context.viewer.role === "administrator" ? row.provisionedDevices : null,
        reprovisionedAt: row.reprovisionedAt,
        presenceScheme: row.presenceScheme,
        presenceSchemeInspectedAt: row.presenceSchemeInspectedAt,
    };
}
