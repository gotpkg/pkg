import { and, eq, lte, notExists } from "drizzle-orm";

import type { StoreContext } from "./context";
import { artifacts, uploads } from "./db/catalog";
import { grants, updateCredentials } from "./db/delivery";
import { pruneLaunchReports } from "./installations/installations";
import { discardUploadBytes } from "./uploads/uploads";

export interface MaintenanceSummary {
    readonly expiredUploads: number;
    readonly expiredGrants: number;
    readonly prunedLaunchReports: number;
    readonly expiredUpdateCredentials: number;
}

/**
 * Periodic cleanup, safe to repeat and to run concurrently: expires abandoned uploads and deletes
 * their private bytes (never an object an artifact uses), and deletes expired grants, expired
 * update credentials and launch reports past retention.
 */
export async function runMaintenance(context: StoreContext): Promise<MaintenanceSummary> {
    const { db } = context.persistence;
    const now = context.clock.now();
    const expired = await db
        .update(uploads)
        .set({ state: "expired" })
        .where(
            and(
                eq(uploads.state, "staged"),
                lte(uploads.expiresAt, now),
                notExists(
                    db
                        .select({ id: artifacts.id })
                        .from(artifacts)
                        .where(eq(artifacts.storageKey, uploads.storageKey)),
                ),
            ),
        )
        .returning({
            storageKey: uploads.storageKey,
            multipartId: uploads.multipartId,
            artworkKey: uploads.artworkKey,
        });
    for (const upload of expired) await discardUploadBytes(context, upload);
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
        expiredGrants: expiredGrants.length,
        prunedLaunchReports: await pruneLaunchReports(context),
        expiredUpdateCredentials: expiredCredentials.length,
    };
}
