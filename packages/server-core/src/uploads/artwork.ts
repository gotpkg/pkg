import { eq } from "drizzle-orm";

import type { ServerContext } from "../context";
import { uploads } from "../db/catalog";
import { ServerError } from "../errors";
import { sanitizeImage } from "../images/sanitize";
import { type Publisher, requirePublisher } from "../publishing/publisher";
import { collectBytes } from "../streams/streams";
import { newId } from "../tokens";
import { findStagedUpload } from "./records";

/** Optional app artwork: a PNG, metadata removed. Publication makes it the app's artwork. */
export async function putUploadArtwork(
    context: ServerContext,
    publisher: Publisher,
    uploadId: string,
    artwork: { readonly length: number; readonly body: ReadableStream<Uint8Array> },
): Promise<void> {
    requirePublisher(publisher);
    const { limits } = context.config;
    const tooLarge = () =>
        new ServerError(
            "image.too-large",
            `Artwork may have at most ${limits.artworkMaxBytes} bytes.`,
        );
    if (artwork.length > limits.artworkMaxBytes) throw tooLarge();
    const upload = await findStagedUpload(context, uploadId);
    const bytes = await collectBytes(
        artwork.body,
        Math.min(artwork.length, limits.artworkMaxBytes),
    ).catch((error: unknown) => {
        throw error instanceof RangeError ? tooLarge() : error;
    });
    const image = sanitizeImage(bytes, {
        formats: ["image/png"],
        maxBytes: limits.artworkMaxBytes,
        maxDimension: limits.imageMaxDimension,
    });
    const artworkKey = `artwork/${newId(context.random, "artwork")}.png`;
    await context.storage.put(artworkKey, image.bytes);
    await context.persistence.db
        .update(uploads)
        .set({ artworkKey })
        .where(eq(uploads.id, uploadId));
    if (upload.artworkKey) await context.storage.delete(upload.artworkKey);
}
