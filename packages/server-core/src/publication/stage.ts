import { eq } from "drizzle-orm";

import type { ServerContext } from "../context";
import { type StoredInspection, uploads } from "../db/catalog";
import { ServerError } from "../errors";
import { inspectIpa } from "../ipa/inspect";
import type { RangeSource } from "../ipa/zip";
import { assembleUpload } from "../uploads/assemble";
import type { UploadRow } from "../uploads/records";

/**
 * Joins and verifies the upload's bytes, then reads the IPA's own metadata. The inspection is
 * kept on the upload, so a publication retried after a conflict does not read the IPA again.
 */
export async function inspectUpload(
    context: ServerContext,
    upload: UploadRow,
): Promise<StoredInspection> {
    await assembleUpload(context, upload);
    const now = context.clock.now();
    const inspection = upload.inspection ?? (await inspectStoredIpa(context, upload, now));
    if (new Date(inspection.profileExpiresAt) <= now) {
        throw new ServerError(
            "ipa.profile-expired",
            `The provisioning profile expired on ${inspection.profileExpiresAt}.`,
        );
    }
    return inspection;
}

async function inspectStoredIpa(
    context: ServerContext,
    upload: UploadRow,
    now: Date,
): Promise<StoredInspection> {
    const source: RangeSource = {
        size: upload.size,
        async read(range) {
            const stream = await context.storage.get(upload.storageKey, range);
            if (!stream)
                throw new Error(`The staged IPA ${upload.storageKey} vanished from storage.`);
            return stream;
        },
    };
    const inspected = await inspectIpa(source, context.config.limits, now);
    const inspection: StoredInspection = {
        ...inspected,
        profileExpiresAt: inspected.profileExpiresAt.toISOString(),
    };
    await context.persistence.db
        .update(uploads)
        .set({ inspection })
        .where(eq(uploads.id, upload.id));
    return inspection;
}
