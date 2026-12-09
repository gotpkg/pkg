import type { ArtifactStorage, CompletedPart } from "@gotpkg/server-core";
import { createS3FileStorage } from "@remix-run/file-storage-s3";
import { AwsClient } from "aws4fetch";

export interface S3StorageSettings {
    endpoint: string;
    bucket: string;
    region: string;
    accessKeyId: string;
    secretAccessKey: string;
}

interface S3Request {
    operation: string;
    key: string;
    query?: Record<string, string>;
    init: RequestInit;
    /** Statuses that answer the operation; any other becomes an error naming S3's code. */
    expect: readonly number[];
}

/**
 * Artifact storage in an S3-compatible bucket, addressed path-style at `endpoint`. Small whole
 * objects go through Remix's S3 file storage; multipart writes, HEAD and (ranged) GET are signed
 * with aws4fetch and stream their bodies, because that package buffers whole objects on `get()`.
 * S3 refuses multipart parts below 5 MiB except the last, which the server's part size satisfies.
 */
export function s3Storage(settings: S3StorageSettings): ArtifactStorage {
    const aws = new AwsClient({
        accessKeyId: settings.accessKeyId,
        secretAccessKey: settings.secretAccessKey,
        region: settings.region,
        service: "s3",
        // Bodies are one-shot streams; the core and its clients retry whole operations instead.
        retries: 0,
    });
    const files = createS3FileStorage({ ...settings, forcePathStyle: true });
    const bucketUrl = `${settings.endpoint.replace(/\/+$/, "")}/${encodeURIComponent(settings.bucket)}`;

    async function send({
        operation,
        key,
        query = {},
        init,
        expect,
    }: S3Request): Promise<Response> {
        const url = new URL(`${bucketUrl}/${key.split("/").map(encodeURIComponent).join("/")}`);
        for (const [name, value] of Object.entries(query)) url.searchParams.set(name, value);
        const response = await fetch(await aws.sign(url, init)).catch((error: unknown) => {
            throw new Error(`S3 ${operation} failed: ${causes(error)}`, { cause: error });
        });
        if (expect.includes(response.status)) return response;
        const code = xmlValue(await response.text().catch(() => ""), "Code");
        throw new Error(`S3 ${operation} failed: ${response.status}${code ? ` ${code}` : ""}`);
    }

    return {
        async createMultipart(key) {
            const response = await send({
                operation: "CreateMultipartUpload",
                key,
                query: { uploads: "" },
                init: { method: "POST" },
                expect: [200],
            });
            const uploadId = xmlValue(await response.text(), "UploadId");
            if (uploadId === undefined)
                throw new Error("S3 CreateMultipartUpload returned no UploadId.");
            return uploadId;
        },

        async uploadPart(key, multipartId, partNumber, body, length) {
            const response = await send({
                operation: "UploadPart",
                key,
                query: { partNumber: String(partNumber), uploadId: multipartId },
                // Fetch fails the request when the body's length differs from Content-Length.
                init: {
                    method: "PUT",
                    body,
                    headers: { "content-length": String(length) },
                    duplex: "half",
                },
                expect: [200],
            });
            const etag = response.headers.get("etag");
            if (etag === null) throw new Error("S3 UploadPart returned no ETag.");
            return etag;
        },

        async completeMultipart(key, multipartId, parts) {
            const response = await send({
                operation: "CompleteMultipartUpload",
                key,
                query: { uploadId: multipartId },
                init: {
                    method: "POST",
                    headers: { "content-type": "application/xml" },
                    body: completionDocument(parts),
                },
                expect: [200],
            });
            const document = await response.text();
            // S3 can report a failed completion as 200 with an error document.
            if (document.includes("<Error>")) {
                throw new Error(`S3 CompleteMultipartUpload failed: ${xmlValue(document, "Code")}`);
            }
        },

        async abortMultipart(key, multipartId) {
            const response = await send({
                operation: "AbortMultipartUpload",
                key,
                query: { uploadId: multipartId },
                init: { method: "DELETE" },
                expect: [204, 404],
            });
            await response.body?.cancel();
        },

        async put(key, bytes) {
            await files.set(key, new File([bytes.slice()], key.split("/").at(-1) ?? key));
        },

        async head(key) {
            const response = await send({
                operation: "HeadObject",
                key,
                init: { method: "HEAD" },
                expect: [200, 404],
            });
            if (response.status === 404) return null;
            return { size: Number(response.headers.get("content-length")) };
        },

        async get(key, range) {
            const headers =
                range === undefined
                    ? undefined
                    : { range: `bytes=${range.offset}-${range.offset + range.length - 1}` };
            const response = await send({
                operation: "GetObject",
                key,
                init: { method: "GET", headers },
                // A server that ignored the range would answer 200 with the whole object.
                expect: [range === undefined ? 200 : 206, 404],
            });
            if (response.status === 404) {
                await response.body?.cancel();
                return null;
            }
            return response.body;
        },

        async delete(key) {
            await files.remove(key);
        },
    };
}

function completionDocument(parts: readonly CompletedPart[]): string {
    const ordered = [...parts].sort((a, b) => a.partNumber - b.partNumber);
    const entries = ordered.map(
        part =>
            `<Part><PartNumber>${part.partNumber}</PartNumber><ETag>${escapeXml(part.tag)}</ETag></Part>`,
    );
    return `<CompleteMultipartUpload>${entries.join("")}</CompleteMultipartUpload>`;
}

/** The messages of an error and its causes, such as fetch's "fetch failed" and why it failed. */
function causes(error: unknown): string {
    const messages: string[] = [];
    for (let current = error; current instanceof Error; current = current.cause) {
        messages.push(current.message);
    }
    return messages.join(": ") || String(error);
}

function xmlValue(document: string, tag: string): string | undefined {
    return new RegExp(`<${tag}>([^<]*)</${tag}>`).exec(document)?.[1];
}

function escapeXml(value: string): string {
    return value
        .replaceAll("&", "&amp;")
        .replaceAll("<", "&lt;")
        .replaceAll(">", "&gt;")
        .replaceAll('"', "&quot;");
}
