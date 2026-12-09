import { and, eq } from "drizzle-orm";

import type { ServerContext } from "../context";
import { apps, artifacts } from "../db/catalog";
import { ServerError } from "../errors";
import type { Compatibility, CompatibilityChange } from "../ipa/compatibility";
import { mayPublishTo, type Publisher, requirePublisher } from "../publishing/publisher";
import { parseVersion } from "../versions/version";
import { type PublicationProblem, publicationProblems } from "./rules";

export interface PreflightRequest {
    readonly teamId: string;
    readonly bundleId: string;
    readonly version: string;
    readonly build: string;
    /** Absent before the build exists. */
    readonly sha256?: string;
    readonly compatibility?: Compatibility;
}

export interface UploadLimits {
    readonly maxSize: number;
    readonly partSize: number;
    readonly uploadExpiresInSeconds: number;
    readonly maxArtworkSize: number;
}

export interface PreflightVerdict {
    readonly appId: string | null;
    readonly newestRelease: { readonly version: string; readonly build: string } | null;
    readonly currentArtifactId: string | null;
    readonly existingArtifact: { readonly id: string; readonly sha256: string } | null;
    readonly currentCompatibility: Compatibility | null;
    readonly compatibilityChanges: CompatibilityChange[];
    readonly limits: UploadLimits;
    /** Every reason publication would be refused now; compatibility-change only without permission. */
    readonly problems: PublicationProblem[];
}

/** What publishing this release would meet, read-only: it reserves and changes nothing. */
export async function preflightPublication(
    context: ServerContext,
    publisher: Publisher,
    request: PreflightRequest,
): Promise<PreflightVerdict> {
    requirePublisher(publisher);
    const version = parseVersion(request.version);
    const build = parseVersion(request.build);
    if (!version || !build)
        throw new ServerError(
            "request.invalid",
            "Version and build must be 1 to 3 numbers separated by dots.",
        );
    const { db } = context.persistence;
    const [app] = await db
        .select()
        .from(apps)
        .where(and(eq(apps.teamId, request.teamId), eq(apps.bundleId, request.bundleId)));
    const releases = app
        ? await db.select().from(artifacts).where(eq(artifacts.appId, app.id))
        : [];
    const current = releases.find(release => release.id === app?.currentArtifactId) ?? null;
    const assessment = publicationProblems({
        releases,
        candidate: {
            version,
            build,
            sha256: request.sha256 ?? null,
            compatibility: request.compatibility ?? null,
        },
        baseline: current?.compatibility ?? null,
        inScope: mayPublishTo(publisher, app?.id ?? null),
    });
    const { limits } = context.config;
    return {
        appId: app?.id ?? null,
        newestRelease: assessment.newest
            ? { version: assessment.newest.version, build: assessment.newest.build }
            : null,
        currentArtifactId: app?.currentArtifactId ?? null,
        existingArtifact: assessment.existing
            ? { id: assessment.existing.id, sha256: assessment.existing.sha256 }
            : null,
        currentCompatibility: current?.compatibility ?? null,
        compatibilityChanges: assessment.compatibilityChanges,
        limits: {
            maxSize: limits.ipaMaxBytes,
            partSize: limits.uploadPartBytes,
            uploadExpiresInSeconds: Math.floor(limits.uploadLifetimeMs / 1000),
            maxArtworkSize: limits.artworkMaxBytes,
        },
        problems: assessment.problems,
    };
}
