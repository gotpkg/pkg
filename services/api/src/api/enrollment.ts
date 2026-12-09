import type { EnrollmentResult, ServerContext } from "@gotpkg/server-core";
import type { Hono } from "hono";

import { submitDeviceEnrollmentResponse } from "@gotpkg/server-core";

import type { ApiEnv } from "./env";

import { problem } from "./problem";

const pages = { home: "/", settings: "/settings/devices" } as const;

/**
 * `POST /device-enrollments/responses`, which iOS Settings sends with the device's signed
 * attributes: a binary body the generated routes do not serve. It carries no credential; the
 * challenge inside binds it to its enrollment. Any media type is accepted, since iOS sends
 * application/pkcs7-signature.
 */
export function registerEnrollmentRoutes(api: Hono<ApiEnv>, context: ServerContext): void {
    const { origin } = context.config.public;
    const maxBytes = context.config.limits.deviceResponseMaxBytes;
    api.post("/device-enrollments/responses", async c => {
        const body = await boundedBody(c.req.raw, maxBytes);
        if (body === null) {
            return problem(
                413,
                "request.too-large",
                "Content Too Large",
                `Send at most ${maxBytes} bytes.`,
            );
        }
        const result = await submitDeviceEnrollmentResponse(context, body);
        return c.redirect(returnUrl(origin, result), 301);
    });
}

/** Where iOS opens Safari after the device answered: the enrollment's page, with the outcome. */
function returnUrl(origin: string, result: EnrollmentResult): string {
    return `${origin}${pages[result.returnTo]}?enrollment=${result.outcome}`;
}

/**
 * The whole body, or null when it is longer than `maxBytes`. An oversized body up to a few times
 * the limit is read and discarded first: answering an HTTP/1.1 request before its body arrives
 * makes many clients see a reset connection instead of the 413.
 */
async function boundedBody(request: Request, maxBytes: number): Promise<Uint8Array | null> {
    const discardLimit = 4 * maxBytes;
    if (Number(request.headers.get("Content-Length")) > discardLimit) return null;
    if (request.body === null) return new Uint8Array();
    const reader = request.body.getReader();
    const chunks: Uint8Array[] = [];
    let total = 0;
    for (let read = await reader.read(); !read.done; read = await reader.read()) {
        total += read.value.length;
        if (total > discardLimit) {
            await reader.cancel();
            return null;
        }
        if (total <= maxBytes) chunks.push(read.value);
    }
    if (total > maxBytes) return null;
    const body = new Uint8Array(total);
    let offset = 0;
    for (const chunk of chunks) {
        body.set(chunk, offset);
        offset += chunk.length;
    }
    return body;
}
