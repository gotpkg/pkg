import { and, eq } from "drizzle-orm";

import type { ServerContext } from "../context";
import { uploads } from "../db/catalog";
import { ServerError } from "../errors";
import { type Publisher, requirePublisher } from "../publishing/publisher";
import { publisherActor } from "../publishing/publisher";
import { newId } from "../tokens";
import { findUpload, presentUpload, stateOf, type Upload } from "./records";

export const sha256Pattern = /^[0-9a-f]{64}$/;

/**
 * Opens a private, resumable staging area for one IPA of `size` bytes, or returns the one this
 * idempotency key already opened for the same size and digest.
 */
export async function createUpload(
    context: ServerContext,
    publisher: Publisher,
    input: { readonly size: number; readonly sha256: string; readonly idempotencyKey: string },
): Promise<{ upload: Upload; created: boolean }> {
    requirePublisher(publisher);
    const { limits } = context.config;
    if (!Number.isSafeInteger(input.size) || input.size < 1)
        throw new ServerError("upload.invalid", "The size must be a positive number of bytes.");
    if (!sha256Pattern.test(input.sha256))
        throw new ServerError("upload.invalid", "sha256 must be 64 lowercase hexadecimal digits.");
    if (input.idempotencyKey.length < 1 || input.idempotencyKey.length > 255) {
        throw new ServerError(
            "upload.invalid",
            "The idempotency key must have 1 to 255 characters.",
        );
    }
    if (input.size > limits.ipaMaxBytes) {
        throw new ServerError(
            "upload.too-large",
            `The server accepts IPAs of at most ${limits.ipaMaxBytes} bytes.`,
            {
                facts: { maxSize: limits.ipaMaxBytes },
            },
        );
    }
    const existing = await findByKey(context, input);
    if (existing) return { upload: existing, created: false };
    const id = newId(context.random, "upl");
    const storageKey = `artifacts/${id}.ipa`;
    const multipartId = await context.storage.createMultipart(storageKey);
    const now = context.clock.now();
    const inserted = await context.persistence.db
        .insert(uploads)
        .values({
            id,
            idempotencyKey: input.idempotencyKey,
            size: input.size,
            sha256: input.sha256,
            partSize: limits.uploadPartBytes,
            partCount: Math.ceil(input.size / limits.uploadPartBytes),
            storageKey,
            multipartId,
            state: "staged",
            createdBy: publisherActor(publisher),
            createdAt: now,
            expiresAt: new Date(now.getTime() + limits.uploadLifetimeMs),
        })
        .onConflictDoNothing({ target: uploads.idempotencyKey })
        .returning({ id: uploads.id });
    if (inserted.length === 0) {
        await context.storage.abortMultipart(storageKey, multipartId);
        const raced = await findByKey(context, input);
        if (!raced) throw new Error("An upload with this idempotency key vanished.");
        return { upload: raced, created: false };
    }
    return { upload: await presentUpload(context, await findUpload(context, id)), created: true };
}

async function findByKey(
    context: ServerContext,
    input: { readonly size: number; readonly sha256: string; readonly idempotencyKey: string },
): Promise<Upload | null> {
    const [row] = await context.persistence.db
        .select()
        .from(uploads)
        .where(eq(uploads.idempotencyKey, input.idempotencyKey));
    if (!row) return null;
    if (row.size !== input.size || row.sha256 !== input.sha256) {
        throw new ServerError(
            "upload.idempotency-conflict",
            "This idempotency key was used for different content.",
        );
    }
    return presentUpload(context, row);
}

export async function getUpload(
    context: ServerContext,
    publisher: Publisher,
    uploadId: string,
): Promise<Upload> {
    requirePublisher(publisher);
    return presentUpload(context, await findUpload(context, uploadId));
}

/**
 * Discards a staged upload and its private bytes. A published upload cannot be deleted. Marking
 * it first stops any publication (which commits only while the upload is staged); deleting the
 * bytes is retried by every later call (and by maintenance) until storage confirms it.
 */
export async function deleteUpload(
    context: ServerContext,
    publisher: Publisher,
    uploadId: string,
): Promise<void> {
    requirePublisher(publisher);
    let row = await findUpload(context, uploadId);
    if (row.state === "staged") {
        const marked = await context.persistence.db
            .update(uploads)
            .set({ state: stateOf(row, context.clock.now()) === "expired" ? "expired" : "aborted" })
            .where(and(eq(uploads.id, uploadId), eq(uploads.state, "staged")))
            .returning({ id: uploads.id });
        // Another request moved it first: a publication, or another deletion or expiry.
        if (marked.length === 0) row = await findUpload(context, uploadId);
    }
    if (row.state === "published") {
        throw new ServerError("upload.closed", "A published upload cannot be deleted.");
    }
    if (!row.bytesDiscardedAt) await discardUploadBytes(context, row);
}

/**
 * Removes the private bytes of an upload no artifact uses, then records that it did. Never
 * called for an upload whose storage key an artifact holds.
 */
export async function discardUploadBytes(
    context: ServerContext,
    row: {
        readonly id: string;
        readonly storageKey: string;
        readonly multipartId: string;
        readonly artworkKey: string | null;
    },
): Promise<void> {
    await context.storage.abortMultipart(row.storageKey, row.multipartId);
    await context.storage.delete(row.storageKey);
    if (row.artworkKey) await context.storage.delete(row.artworkKey);
    await context.persistence.db
        .update(uploads)
        .set({ bytesDiscardedAt: context.clock.now() })
        .where(eq(uploads.id, row.id));
}
