import { and, eq, gt, inArray, isNull, lte, notExists, type SQL, sql } from "drizzle-orm";

import type { ServerContext } from "./context";
import { apps, artifacts, uploads } from "./db/catalog";
import { grants, updateCredentials } from "./db/delivery";
import { pruneLaunchReports } from "./installations/installations";
import { discardUploadBytes } from "./uploads/uploads";

export interface MaintenanceSummary {
    readonly expiredUploads: number;
    /** Uploads whose private bytes this run deleted, including retries of earlier failures. */
    readonly discardedUploads: number;
    /** Uploads whose bytes storage failed to delete this run; the next run retries them. */
    readonly discardFailures: number;
    readonly expiredGrants: number;
    readonly prunedLaunchReports: number;
    readonly expiredUpdateCredentials: number;
}

/**
 * Periodic cleanup, safe to repeat and to run concurrently: expires abandoned uploads, deletes the
 * private bytes of every finished upload no artifact uses and no unexpired grant pins until storage
 * confirms it (never an object an artifact uses, so an IPA re-provisioning replaced lives until
 * the last grant issued for it expires), and deletes expired grants, expired update credentials
 * and launch reports past retention.
 */
export async function runMaintenance(context: ServerContext): Promise<MaintenanceSummary> {
    const { db } = context.persistence;
    const now = context.clock.now();
    const unused = notExists(
        db
            .select({ id: artifacts.id })
            .from(artifacts)
            .where(eq(artifacts.storageKey, uploads.storageKey)),
    );
    const unpinned = notExists(
        db
            .select({ tokenHash: grants.tokenHash })
            .from(grants)
            .where(and(eq(grants.storageKey, uploads.storageKey), gt(grants.expiresAt, now))),
    );
    // Marking first fences publication; the bytes go below, and again on later runs if needed.
    const expired = await db
        .update(uploads)
        .set({ state: "expired" })
        .where(and(eq(uploads.state, "staged"), lte(uploads.expiresAt, now), unused))
        .returning({ id: uploads.id });
    const discards = await discardFinishedUploads(context, [unused, unpinned]);
    const expiredGrants = await db
        .delete(grants)
        .where(lte(grants.expiresAt, now))
        .returning({ tokenHash: grants.tokenHash });
    const expiredCredentials = await db
        .delete(updateCredentials)
        .where(lte(updateCredentials.expiresAt, now))
        .returning({ id: updateCredentials.id });
    return {
        expiredUploads: expired.length,
        ...discards,
        expiredGrants: expiredGrants.length,
        prunedLaunchReports: await pruneLaunchReports(context),
        expiredUpdateCredentials: expiredCredentials.length,
    };
}

/**
 * One storage failure leaves that upload for the next run and does not stop the others. Artwork
 * the upload brought stays while its app shows it.
 */
async function discardFinishedUploads(
    context: ServerContext,
    unreferenced: readonly SQL[],
): Promise<{ discardedUploads: number; discardFailures: number }> {
    const pending = await context.persistence.db
        .select({
            upload: uploads,
            artworkShown:
                sql<boolean>`exists (select 1 from ${apps} where ${apps.artworkKey} = ${uploads.artworkKey})`.mapWith(
                    Boolean,
                ),
        })
        .from(uploads)
        .where(
            and(
                inArray(uploads.state, ["expired", "aborted", "published"]),
                isNull(uploads.bytesDiscardedAt),
                ...unreferenced,
            ),
        );
    let discardFailures = 0;
    for (const { upload, artworkShown } of pending) {
        try {
            await discardUploadBytes(
                context,
                artworkShown ? { ...upload, artworkKey: null } : upload,
            );
        } catch {
            discardFailures++;
        }
    }
    return { discardedUploads: pending.length - discardFailures, discardFailures };
}
