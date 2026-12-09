import type { ServerContext } from "@gotpkg/server-core";
import type { Context, Hono, MiddlewareHandler } from "hono";

import {
    getUpload,
    parseContentDigest,
    putUploadArtwork,
    putUploadPart,
    setProfileImage,
} from "@gotpkg/server-core";
import { every } from "hono/combine";

import type { ApiEnv } from "./env";
import type { SecurityRequirement } from "./security";

import { memberOf, publisherOf } from "./caller";
import { operationSecurity } from "./document";
import { me } from "./present-members";
import { presentUpload } from "./present-publishing";
import { problem } from "./problem";

export type MiddlewareFor = (operation: {
    readonly id: string;
    readonly security: readonly SecurityRequirement[];
}) => MiddlewareHandler<ApiEnv>[];

/**
 * The operations whose request body is raw bytes, which the generated routes do not serve:
 * profile images, upload parts and upload artwork. Each streams its body to server-core without
 * buffering it, after the same security middleware the generated routes run.
 */
export function registerBinaryRoutes(
    api: Hono<ApiEnv>,
    context: ServerContext,
    middlewareFor: MiddlewareFor,
) {
    const secured = (id: string) =>
        every(...middlewareFor({ id, security: operationSecurity(id) }));

    api.put("/me/image", secured("putMyImage"), async c => {
        const body = rawBody(c, ["image/jpeg", "image/png"]);
        if (body instanceof Response) {
            return body;
        }
        const oversized = await refuseOversized(body, context.config.limits.profileImageMaxBytes);
        if (oversized !== null) {
            return oversized;
        }
        const { memberId } = memberOf(c);
        await setProfileImage(context, memberId, body);
        return c.json(await me(context, memberId), 200);
    });

    api.put("/uploads/:uploadId/parts/:partNumber", secured("putUploadPart"), async c => {
        const partNumber = Number(c.req.param("partNumber"));
        const sha256 = parseContentDigest(c.req.header("Content-Digest") ?? null);
        if (
            !Number.isInteger(partNumber) ||
            partNumber < 1 ||
            partNumber > 10_000 ||
            sha256 === null
        ) {
            return problem(
                400,
                "request.malformed",
                "Bad Request",
                "Send a part number and a Content-Digest of sha-256=:<base64>:.",
            );
        }
        const body = rawBody(c, ["application/octet-stream"]);
        if (body instanceof Response) {
            return body;
        }
        const part = await refusingAfterBody(body, context.config.limits.uploadPartBytes, () =>
            putUploadPart(context, publisherOf(c), c.req.param("uploadId"), partNumber, {
                ...body,
                sha256,
            }),
        );
        return c.json(part, 200);
    });

    api.put("/uploads/:uploadId/artwork", secured("putUploadArtwork"), async c => {
        const body = rawBody(c, ["image/png"]);
        if (body instanceof Response) {
            return body;
        }
        const oversized = await refuseOversized(body, context.config.limits.artworkMaxBytes);
        if (oversized !== null) {
            return oversized;
        }
        const publisher = publisherOf(c);
        const uploadId = c.req.param("uploadId");
        await putUploadArtwork(context, publisher, uploadId, body);
        return c.json(presentUpload(await getUpload(context, publisher, uploadId)), 200);
    });
}

/** The streamed body and its declared length, or the problem that refuses the request. */
function rawBody(
    c: Context<ApiEnv>,
    mediaTypes: readonly string[],
): { length: number; body: ReadableStream<Uint8Array> } | Response {
    const mediaType =
        (c.req.header("Content-Type") ?? "").split(";")[0]?.trim().toLowerCase() ?? "";
    if (!mediaTypes.includes(mediaType)) {
        return problem(
            415,
            "request.unsupported-media-type",
            "Unsupported Media Type",
            `Send ${mediaTypes.join(" or ")}.`,
        );
    }
    const declared = c.req.header("Content-Length");
    const length = declared === undefined ? Number.NaN : Number(declared);
    if (!Number.isSafeInteger(length) || length < 0) {
        return problem(
            411,
            "request.length-required",
            "Length Required",
            "Send the body with a Content-Length.",
        );
    }
    return {
        length,
        body: c.req.raw.body ?? new ReadableStream({ start: controller => controller.close() }),
    };
}

/**
 * Refuses an image whose declared length is over its limit before server-core reads it. A body up
 * to a few times the limit is read and discarded first: answering an HTTP/1.1 request before its
 * body arrives makes many clients see a reset connection instead of the 413.
 */
async function refuseOversized(
    image: { length: number; body: ReadableStream<Uint8Array> },
    maxBytes: number,
): Promise<Response | null> {
    if (image.length <= maxBytes) {
        return null;
    }
    if (image.length <= 4 * maxBytes) {
        await image.body.pipeTo(new WritableStream());
    }
    return problem(
        413,
        "image.too-large",
        "The image is too large",
        `Send at most ${maxBytes} bytes.`,
    );
}

/**
 * Runs `work` with the body; when it refuses the request without reading the body (a conflicting
 * or closed upload), reads and discards a body up to `maxBytes` first, so an HTTP/1.1 client
 * receives the refusal rather than a reset connection.
 */
async function refusingAfterBody<T>(
    request: { length: number; body: ReadableStream<Uint8Array> },
    maxBytes: number,
    work: () => Promise<T>,
): Promise<T> {
    try {
        return await work();
    } catch (error) {
        if (!request.body.locked && request.length <= maxBytes) {
            // The client may already have gone; the refusal is answered either way.
            await request.body.pipeTo(new WritableStream()).catch(() => undefined);
        }
        throw error;
    }
}
