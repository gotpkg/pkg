import type { ArtifactStorage, ByteRange, CompletedPart } from "@gotpkg/server-core";

/**
 * Artifact storage in a private R2 bucket. Bodies stream through the binding in both
 * directions; nothing holds a whole object. R2 requires every multipart part but the last to be
 * at least 5 MiB and of equal size, which the server's part size (64 MiB) satisfies.
 */
export function r2Storage(bucket: R2Bucket): ArtifactStorage {
    return {
        async createMultipart(key) {
            return (await bucket.createMultipartUpload(key)).uploadId;
        },

        async uploadPart(key, multipartId, partNumber, body, length) {
            const upload = bucket.resumeMultipartUpload(key, multipartId);
            // R2 needs the length up front; FixedLengthStream also fails the write when the body
            // carries more or fewer bytes than promised.
            const sized = body.pipeThrough(new FixedLengthStream(length));
            return (await upload.uploadPart(partNumber, sized)).etag;
        },

        async completeMultipart(key, multipartId, parts: readonly CompletedPart[]) {
            const upload = bucket.resumeMultipartUpload(key, multipartId);
            const ordered = [...parts].sort((a, b) => a.partNumber - b.partNumber);
            await upload.complete(
                ordered.map(part => ({ partNumber: part.partNumber, etag: part.tag })),
            );
        },

        async abortMultipart(key, multipartId) {
            try {
                await bucket.resumeMultipartUpload(key, multipartId).abort();
            } catch (error) {
                if (!isMissingUpload(error)) {
                    throw error;
                }
            }
        },

        async put(key, bytes) {
            await bucket.put(key, bytes);
        },

        async head(key) {
            const object = await bucket.head(key);
            return object === null ? null : { size: object.size };
        },

        async get(key, range?: ByteRange) {
            const object = await bucket.get(key, range === undefined ? undefined : { range });
            return object === null ? null : object.body;
        },

        async delete(key) {
            await bucket.delete(key);
        },
    };
}

/** R2 reports an upload it no longer knows (completed, aborted, expired) as NoSuchUpload. */
function isMissingUpload(error: unknown): boolean {
    return error instanceof Error && /NoSuchUpload|does not exist/i.test(error.message);
}
