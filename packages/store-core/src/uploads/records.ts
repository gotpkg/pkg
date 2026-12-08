import { and, asc, eq, ne } from "drizzle-orm";

import type { StoreContext } from "../context";
import { uploadParts, uploads } from "../db/catalog";
import { StoreError } from "../errors";

export type UploadRow = typeof uploads.$inferSelect;

/**
 * The tag of a part row whose bytes a request is still writing. Such a claim is not a received
 * part: listings, assembly and cleanup look only at rows with a storage tag.
 */
export const inProgressTag = "";
export type UploadState = "staged" | "published" | "expired" | "aborted";

export interface Upload {
    readonly id: string;
    readonly size: number;
    readonly sha256: string;
    readonly partSize: number;
    readonly partCount: number;
    readonly maxSize: number;
    readonly expiresAt: Date;
    /** Part numbers stored, ascending. */
    readonly receivedParts: number[];
    readonly artwork: boolean;
    readonly state: UploadState;
    readonly artifactId: string | null;
}

/** A staged upload past its expiry is expired, whether or not cleanup has run. */
export function stateOf(row: UploadRow, now: Date): UploadState {
    return row.state === "staged" && row.expiresAt <= now ? "expired" : row.state;
}

export async function findUpload(context: StoreContext, uploadId: string): Promise<UploadRow> {
    const [row] = await context.persistence.db
        .select()
        .from(uploads)
        .where(eq(uploads.id, uploadId));
    if (!row) throw new StoreError("upload.not-found", "No upload has this ID.");
    return row;
}

/** The upload, refused unless it is still staged and unexpired. */
export async function findStagedUpload(
    context: StoreContext,
    uploadId: string,
): Promise<UploadRow> {
    const row = await findUpload(context, uploadId);
    const state = stateOf(row, context.clock.now());
    if (state === "expired")
        throw new StoreError("upload.expired", "The upload expired; start a new one.");
    if (state !== "staged")
        throw new StoreError("upload.closed", `The upload is ${state} and accepts no changes.`);
    return row;
}

export async function presentUpload(context: StoreContext, row: UploadRow): Promise<Upload> {
    const parts = await context.persistence.db
        .select({ partNumber: uploadParts.partNumber })
        .from(uploadParts)
        .where(and(eq(uploadParts.uploadId, row.id), ne(uploadParts.tag, inProgressTag)))
        .orderBy(asc(uploadParts.partNumber));
    return {
        id: row.id,
        size: row.size,
        sha256: row.sha256,
        partSize: row.partSize,
        partCount: row.partCount,
        maxSize: context.config.limits.ipaMaxBytes,
        expiresAt: row.expiresAt,
        receivedParts: parts.map(part => part.partNumber),
        artwork: row.artworkKey !== null,
        state: stateOf(row, context.clock.now()),
        artifactId: row.artifactId,
    };
}

/** The exact length of a part: the part size, except for the last part. */
export function partLength(
    row: Pick<UploadRow, "size" | "partSize" | "partCount">,
    partNumber: number,
): number {
    return partNumber < row.partCount
        ? row.partSize
        : row.size - row.partSize * (row.partCount - 1);
}
