import { and, asc, eq, isNull, ne } from "drizzle-orm";

import type { ServerContext } from "../context";
import { uploadParts, uploads } from "../db/catalog";
import { hex } from "../encoding";
import { ServerError } from "../errors";
import { inProgressTag, type UploadRow } from "./records";

/**
 * Joins a staged upload's parts into one private object and verifies its length and digest.
 * Repeating it after success does nothing. A wrong length or digest discards the joined bytes
 * and every part, so the publisher can send them again into the same upload.
 */
export async function assembleUpload(context: ServerContext, upload: UploadRow): Promise<void> {
    if (upload.assembledAt) return;
    const parts = await context.persistence.db
        .select()
        .from(uploadParts)
        .where(and(eq(uploadParts.uploadId, upload.id), ne(uploadParts.tag, inProgressTag)))
        .orderBy(asc(uploadParts.partNumber));
    const received = new Set(parts.map(part => part.partNumber));
    const missing = Array.from({ length: upload.partCount }, (_, index) => index + 1).filter(
        number => !received.has(number),
    );
    if (missing.length > 0) {
        throw new ServerError(
            "upload.parts-missing",
            `Parts ${missing.join(", ")} have not been uploaded.`,
            {
                facts: { missingParts: missing },
            },
        );
    }
    // A completed write whose recording was lost leaves the object in place; complete it once only.
    if (!(await context.storage.head(upload.storageKey))) {
        await context.storage.completeMultipart(
            upload.storageKey,
            upload.multipartId,
            parts.map(part => ({ partNumber: part.partNumber, tag: part.tag })),
        );
    }
    await verifyAssembly(context, upload);
    await context.persistence.db
        .update(uploads)
        .set({ assembledAt: context.clock.now() })
        .where(and(eq(uploads.id, upload.id), isNull(uploads.assembledAt)));
}

async function verifyAssembly(context: ServerContext, upload: UploadRow): Promise<void> {
    const head = await context.storage.head(upload.storageKey);
    if (head?.size !== upload.size) {
        await restartUpload(context, upload);
        throw new ServerError(
            "upload.length-mismatch",
            `The joined parts are not ${upload.size} bytes; send every part again.`,
        );
    }
    const body = await context.storage.get(upload.storageKey);
    if (!body) throw new Error(`The assembled upload ${upload.id} vanished from storage.`);
    if (hex(await context.sha256.digest(body)) !== upload.sha256) {
        await restartUpload(context, upload);
        throw new ServerError(
            "upload.digest-mismatch",
            "The joined parts do not match the upload's SHA-256; send every part again.",
        );
    }
}

async function restartUpload(context: ServerContext, upload: UploadRow): Promise<void> {
    await context.storage.delete(upload.storageKey);
    const multipartId = await context.storage.createMultipart(upload.storageKey);
    const { db } = context.persistence;
    await context.persistence.atomic([
        db.delete(uploadParts).where(eq(uploadParts.uploadId, upload.id)),
        db
            .update(uploads)
            .set({ multipartId, assembledAt: null, inspection: null })
            .where(eq(uploads.id, upload.id)),
    ]);
}
