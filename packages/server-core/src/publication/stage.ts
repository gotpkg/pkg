import { eq } from "drizzle-orm";

import type { ServerContext } from "../context";
import { type StoredInspection, uploads } from "../db/catalog";
import { ServerError } from "../errors";
import { inspectIpa } from "../ipa/inspect";
import type { RangeSource } from "../ipa/zip";
import { assembleUpload } from "../uploads/assemble";
import type { UploadRow } from "../uploads/records";

/** An upload's inspection with its presence scheme read: null when the app does not register it. */
export type UploadInspection = StoredInspection & { readonly presenceScheme: string | null };

/**
 * Joins and verifies the upload's bytes, then reads the IPA's own metadata. The inspection is
 * kept on the upload, so a publication retried after a conflict does not read the IPA again;
 * one kept before the server read presence schemes is read again.
 */
export async function inspectUpload(
    context: ServerContext,
    upload: UploadRow,
): Promise<UploadInspection> {
    await assembleUpload(context, upload);
    const now = context.clock.now();
    const inspection = readsPresenceScheme(upload.inspection)
        ? upload.inspection
        : await inspectStoredIpa(context, upload, now);
    const profiles = [inspection, ...(inspection.extensions ?? [])];
    const expired = profiles.find(profile => new Date(profile.profileExpiresAt) <= now);
    if (expired) {
        throw new ServerError(
            "ipa.profile-expired",
            `A provisioning profile in the IPA expired on ${expired.profileExpiresAt}.`,
            { facts: { profileExpiresAt: expired.profileExpiresAt } },
        );
    }
    return inspection;
}

function readsPresenceScheme(inspection: StoredInspection | null): inspection is UploadInspection {
    return inspection?.presenceScheme !== undefined;
}

async function inspectStoredIpa(
    context: ServerContext,
    upload: UploadRow,
    now: Date,
): Promise<UploadInspection> {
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
    const { signingCertificates, presenceScheme, ...rest } = inspected;
    // A stored inspection without certificates means none could be read; the artifact gets null.
    const inspection: UploadInspection = {
        ...rest,
        ...(signingCertificates === null ? {} : { signingCertificates }),
        presenceScheme: presenceScheme ?? null,
        profileExpiresAt: inspected.profileExpiresAt.toISOString(),
        extensions: inspected.extensions.map(extension => ({
            ...extension,
            profileExpiresAt: extension.profileExpiresAt.toISOString(),
        })),
    };
    await context.persistence.db
        .update(uploads)
        .set({ inspection })
        .where(eq(uploads.id, upload.id));
    return inspection;
}
