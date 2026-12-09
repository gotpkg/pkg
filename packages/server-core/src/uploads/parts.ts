import { and, eq, ne } from "drizzle-orm";

import type { ServerContext } from "../context";
import { uploadParts } from "../db/catalog";
import { base64ToBytes, hex } from "../encoding";
import { ServerError } from "../errors";
import { type Publisher, requirePublisher } from "../publishing/publisher";
import { measure } from "./measure";
import { findStagedUpload, inProgressTag, partLength, type UploadRow } from "./records";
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

type Claim = { readonly kind: "stored" } | { readonly kind: "claimed"; readonly claimedAt: Date };

/**
 * Stores one part. A request first claims the part in the database, and only the claimant
 * streams it to private storage, hashing and counting as it goes; a part that misses its
 * declared length or digest, or whose write fails, gives its claim up. While another request
 * holds the claim the part is refused as in progress, until the claim goes stale. Sending a
 * stored part's bytes again succeeds without touching storage; different bytes are refused.
 */
export async function putUploadPart(
    context: ServerContext,
    publisher: Publisher,
    uploadId: string,
    partNumber: number,
    part: PartBody,
): Promise<UploadPart> {
    requirePublisher(publisher);
    const upload = await findStagedUpload(context, uploadId);
    const length = checkPart(upload, partNumber, part);
    const claim = await claimPart(context, upload, partNumber, part);
    const stored = { partNumber, size: length, sha256: part.sha256 };
    if (claim.kind === "stored") {
        const measured = measure(context, part.body, length);
        await drain(measured.stream);
        await measured.verify(part.sha256, partNumber);
        return stored;
    }
    try {
        const measured = measure(context, part.body, length);
        const tag = await context.storage.uploadPart(
            upload.storageKey,
            upload.multipartId,
            partNumber,
            measured.stream,
            length,
        );
        await measured.verify(part.sha256, partNumber);
        if (!(await finishClaim(context, uploadId, partNumber, claim.claimedAt, tag))) {
            // Another request took the stale claim over and may have stored the part after this
            // write, or before it. Storage no longer matches either record, so neither stands.
            await forgetStoredPart(context, uploadId, partNumber);
            throw inProgress(partNumber);
        }
    } catch (error) {
        await releaseClaim(context, uploadId, partNumber, claim.claimedAt);
        throw error;
    }
    return stored;
}

function checkPart(upload: UploadRow, partNumber: number, part: PartBody): number {
    if (!Number.isInteger(partNumber) || partNumber < 1 || partNumber > upload.partCount) {
        throw new ServerError(
            "upload.part-out-of-range",
            `Parts are numbered 1 to ${upload.partCount}.`,
        );
    }
    const length = partLength(upload, partNumber);
    if (part.length !== length) {
        throw new ServerError(
            "upload.part-length-mismatch",
            `Part ${partNumber} must have exactly ${length} bytes.`,
            { facts: { expectedLength: length } },
        );
    }
    if (!sha256Pattern.test(part.sha256)) {
        throw new ServerError("upload.invalid", "The part's digest is not a SHA-256.");
    }
    return length;
}

/** Finds the part stored, or claims it for this request: new, or taken over once stale. */
async function claimPart(
    context: ServerContext,
    upload: UploadRow,
    partNumber: number,
    part: PartBody,
): Promise<Claim> {
    const { db } = context.persistence;
    const thisPart = and(
        eq(uploadParts.uploadId, upload.id),
        eq(uploadParts.partNumber, partNumber),
    );
    for (let attempt = 0; attempt < 3; attempt++) {
        const [row] = await db.select().from(uploadParts).where(thisPart);
        if (row && row.tag !== inProgressTag) {
            if (row.sha256 !== part.sha256) throw conflict(partNumber);
            return { kind: "stored" };
        }
        if (upload.assembledAt) {
            throw new ServerError("upload.closed", "The upload's parts were already joined.");
        }
        const claimedAt = context.clock.now();
        const claim = {
            size: part.length,
            sha256: part.sha256,
            tag: inProgressTag,
            receivedAt: claimedAt,
        };
        if (!row) {
            const inserted = await db
                .insert(uploadParts)
                .values({ uploadId: upload.id, partNumber, ...claim })
                .onConflictDoNothing()
                .returning({ partNumber: uploadParts.partNumber });
            if (inserted.length > 0) return { kind: "claimed", claimedAt };
            continue;
        }
        const age = claimedAt.getTime() - row.receivedAt.getTime();
        if (age < context.config.limits.uploadPartClaimStaleMs) throw inProgress(partNumber);
        const taken = await db
            .update(uploadParts)
            .set(claim)
            .where(
                and(
                    thisPart,
                    eq(uploadParts.tag, inProgressTag),
                    eq(uploadParts.receivedAt, row.receivedAt),
                ),
            )
            .returning({ partNumber: uploadParts.partNumber });
        if (taken.length > 0) return { kind: "claimed", claimedAt };
    }
    throw inProgress(partNumber);
}

/** Records the stored part; false when this request's claim was taken over meanwhile. */
async function finishClaim(
    context: ServerContext,
    uploadId: string,
    partNumber: number,
    claimedAt: Date,
    tag: string,
): Promise<boolean> {
    const finished = await context.persistence.db
        .update(uploadParts)
        .set({ tag, receivedAt: context.clock.now() })
        .where(heldClaim(uploadId, partNumber, claimedAt))
        .returning({ partNumber: uploadParts.partNumber });
    return finished.length > 0;
}

async function releaseClaim(
    context: ServerContext,
    uploadId: string,
    partNumber: number,
    claimedAt: Date,
): Promise<void> {
    await context.persistence.db
        .delete(uploadParts)
        .where(heldClaim(uploadId, partNumber, claimedAt));
}

async function forgetStoredPart(context: ServerContext, uploadId: string, partNumber: number) {
    await context.persistence.db
        .delete(uploadParts)
        .where(
            and(
                eq(uploadParts.uploadId, uploadId),
                eq(uploadParts.partNumber, partNumber),
                ne(uploadParts.tag, inProgressTag),
            ),
        );
}

function heldClaim(uploadId: string, partNumber: number, claimedAt: Date) {
    return and(
        eq(uploadParts.uploadId, uploadId),
        eq(uploadParts.partNumber, partNumber),
        eq(uploadParts.tag, inProgressTag),
        eq(uploadParts.receivedAt, claimedAt),
    );
}

function conflict(partNumber: number): ServerError {
    return new ServerError(
        "upload.part-conflict",
        `Part ${partNumber} was already stored with other content.`,
    );
}

function inProgress(partNumber: number): ServerError {
    return new ServerError(
        "upload.part-in-progress",
        `Another request is storing part ${partNumber}. Send it again in a few seconds.`,
        { headers: { "Retry-After": "5" } },
    );
}

async function drain(stream: ReadableStream<Uint8Array>): Promise<void> {
    const reader = stream.getReader();
    while (!(await reader.read()).done);
}
