import { and, eq } from "drizzle-orm";

import type { StoreContext } from "../context";
import { uploadParts } from "../db/catalog";
import { base64ToBytes, hex } from "../encoding";
import { StoreError } from "../errors";
import type { IncrementalSha256 } from "../ports";
import { type Publisher, requirePublisher } from "../publishing/publisher";
import { findStagedUpload, partLength } from "./records";
import { sha256Pattern } from "./uploads";

export interface UploadPart {
    readonly partNumber: number;
    readonly size: number;
    readonly sha256: string;
}

export interface PartBody {
    readonly body: ReadableStream<Uint8Array>;
    /** The request's Content-Length. */
    readonly length: number;
    /** The request's Content-Digest, as hex. */
    readonly sha256: string;
}

/** The hex SHA-256 of a `Content-Digest: sha-256=:<base64>:` header, or null without one. */
export function parseContentDigest(header: string | null): string | null {
    const match = header?.match(/(?:^|,)\s*sha-256=:([A-Za-z0-9+/=]+):/);
    const bytes = match?.[1] ? base64ToBytes(match[1]) : null;
    return bytes?.length === 32 ? hex(bytes) : null;
}

/**
 * Stores one part. Its bytes stream to private storage while being hashed and counted; a part
 * that misses its declared length or digest is not recorded. Sending a stored part's bytes again
 * succeeds without touching storage; different bytes for a stored part are refused.
 */
export async function putUploadPart(
    context: StoreContext,
    publisher: Publisher,
    uploadId: string,
    partNumber: number,
    part: PartBody,
): Promise<UploadPart> {
    requirePublisher(publisher);
    const upload = await findStagedUpload(context, uploadId);
    if (!Number.isInteger(partNumber) || partNumber < 1 || partNumber > upload.partCount) {
        throw new StoreError(
            "upload.part-out-of-range",
            `Parts are numbered 1 to ${upload.partCount}.`,
        );
    }
    const length = partLength(upload, partNumber);
    if (part.length !== length) {
        throw new StoreError(
            "upload.part-length-mismatch",
            `Part ${partNumber} must have exactly ${length} bytes.`,
            {
                facts: { expectedLength: length },
            },
        );
    }
    if (!sha256Pattern.test(part.sha256))
        throw new StoreError("upload.invalid", "The part's digest is not a SHA-256.");
    const stored = await storedPart(context, uploadId, partNumber);
    if (stored && stored.sha256 !== part.sha256) throw conflict(partNumber);
    if (upload.assembledAt && !stored)
        throw new StoreError("upload.closed", "The upload's parts were already joined.");
    const hasher = context.sha256.incremental();
    const counted = { bytes: 0 };
    const measured = part.body.pipeThrough(measuring(hasher, counted, length));
    let tag: string | null = null;
    if (stored) await drain(measured);
    else
        tag = await context.storage.uploadPart(
            upload.storageKey,
            upload.multipartId,
            partNumber,
            measured,
            length,
        );
    if (counted.bytes !== length) {
        throw new StoreError(
            "upload.part-length-mismatch",
            `Part ${partNumber} must have exactly ${length} bytes.`,
        );
    }
    if (hex(await hasher.digest()) !== part.sha256) {
        throw new StoreError(
            "upload.part-digest-mismatch",
            `Part ${partNumber} does not match its Content-Digest.`,
        );
    }
    if (tag !== null)
        await recordPart(context, uploadId, partNumber, { size: length, sha256: part.sha256, tag });
    return { partNumber, size: length, sha256: part.sha256 };
}

async function storedPart(context: StoreContext, uploadId: string, partNumber: number) {
    const [row] = await context.persistence.db
        .select()
        .from(uploadParts)
        .where(and(eq(uploadParts.uploadId, uploadId), eq(uploadParts.partNumber, partNumber)));
    return row ?? null;
}

async function recordPart(
    context: StoreContext,
    uploadId: string,
    partNumber: number,
    part: { size: number; sha256: string; tag: string },
): Promise<void> {
    await context.persistence.db
        .insert(uploadParts)
        .values({ uploadId, partNumber, ...part, receivedAt: context.clock.now() })
        .onConflictDoNothing();
    const recorded = await storedPart(context, uploadId, partNumber);
    if (recorded?.sha256 !== part.sha256) throw conflict(partNumber);
}

function conflict(partNumber: number): StoreError {
    return new StoreError(
        "upload.part-conflict",
        `Part ${partNumber} was already stored with other content.`,
    );
}

/** Passes chunks through while hashing and counting them, failing once past `limit` bytes. */
function measuring(
    hasher: IncrementalSha256,
    counted: { bytes: number },
    limit: number,
): TransformStream<Uint8Array, Uint8Array> {
    return new TransformStream({
        async transform(chunk, controller) {
            counted.bytes += chunk.length;
            if (counted.bytes > limit) {
                controller.error(
                    new StoreError(
                        "upload.part-length-mismatch",
                        "The part is longer than its Content-Length.",
                    ),
                );
                return;
            }
            await hasher.update(chunk);
            controller.enqueue(chunk);
        },
    });
}

async function drain(stream: ReadableStream<Uint8Array>): Promise<void> {
    const reader = stream.getReader();
    while (!(await reader.read()).done);
}
