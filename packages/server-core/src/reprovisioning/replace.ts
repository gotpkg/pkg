import { eq, sql } from "drizzle-orm";

import { auditStatement } from "../audit";
import type { ServerContext } from "../context";
import { apps, artifacts, type StoredInspection, uploads } from "../db/catalog";
import { commit, guard } from "../persistence/atomic";
import type { AtomicStatement } from "../ports";
import { type Publisher, publisherActor } from "../publishing/publisher";
import type { UploadRow } from "../uploads/records";
import { discardUploadBytes } from "../uploads/uploads";
import { deviceChanges, type Replacement, reprovisionedAction } from "./receipt";
import type { ReprovisionTarget } from "./target";

// The atomic writes that end a re-provisioning. Each resolves false when a concurrent change made
// its guards fail, so nothing was written and the caller decides again.

/**
 * Points the artifact at the upload's IPA and records its presence-scheme inspection,
 * compare-and-set on the IPA and current build the caller saw, marks the upload used, and records
 * the audit receipt. Queues no notification.
 */
export async function replaceArtifactIpa(
    context: ServerContext,
    publisher: Publisher,
    upload: UploadRow,
    target: ReprovisionTarget,
    inspection: StoredInspection,
): Promise<Replacement | null> {
    const { db } = context.persistence;
    const { app, artifact } = target;
    const now = context.clock.now();
    const replacement: Replacement = {
        uploadId: upload.id,
        previousSha256: artifact.sha256,
        sha256: upload.sha256,
        size: upload.size,
        profileExpiresAt: inspection.profileExpiresAt,
        ...deviceChanges(artifact.provisionedDevices, inspection.provisionedDevices),
    };
    const committed = await commit(context.persistence, [
        ...useUpload(context, upload, artifact.id),
        guard(
            db,
            sql`exists (select 1 from ${artifacts} inner join ${apps} on ${apps.currentArtifactId} = ${artifacts.id} where ${artifacts.id} = ${artifact.id} and ${artifacts.withdrawnAt} is null and ${artifacts.storageKey} = ${artifact.storageKey} and ${artifacts.sha256} = ${artifact.sha256})`,
        ),
        db
            .update(artifacts)
            .set({
                sha256: upload.sha256,
                size: upload.size,
                storageKey: upload.storageKey,
                provisionedDevices: inspection.provisionedDevices,
                extensions: inspection.extensions ?? null,
                signingCertificates: inspection.signingCertificates ?? null,
                profileExpiresAt: new Date(inspection.profileExpiresAt),
                reprovisionedAt: now,
                ...(inspection.presenceScheme === undefined
                    ? {}
                    : {
                          presenceScheme: inspection.presenceScheme,
                          presenceSchemeInspectedAt: now,
                      }),
            })
            .where(eq(artifacts.id, artifact.id)),
        auditStatement(context, {
            action: reprovisionedAction,
            actor: publisherActor(publisher),
            subject: artifact.id,
            details: {
                appId: app.id,
                version: artifact.version,
                build: artifact.build,
                ...replacement,
            },
        }),
    ]);
    return committed ? replacement : null;
}

/**
 * The artifact already has the upload's bytes: the upload resolves to it, nothing else changes,
 * and the upload's own copy is deleted.
 */
export async function keepIdenticalIpa(
    context: ServerContext,
    upload: UploadRow,
    artifactId: string,
): Promise<boolean> {
    if (!(await commit(context.persistence, useUpload(context, upload, artifactId)))) return false;
    try {
        await discardUploadBytes(context, upload);
    } catch {
        // The receipt stands; maintenance deletes these unused bytes on a later run.
    }
    return true;
}

function useUpload(
    context: ServerContext,
    upload: UploadRow,
    artifactId: string,
): AtomicStatement[] {
    const { db } = context.persistence;
    return [
        guard(
            db,
            sql`exists (select 1 from ${uploads} where ${uploads.id} = ${upload.id} and ${uploads.state} = 'staged' and ${uploads.artifactId} is null)`,
        ),
        db.update(uploads).set({ state: "published", artifactId }).where(eq(uploads.id, upload.id)),
    ];
}
