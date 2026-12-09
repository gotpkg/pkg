import { createHash, timingSafeEqual } from "node:crypto";

import type { NotificationDelivery } from "@gotpkg/server-core";

import {
    DELIVERIES_PATH,
    deliveriesRequest,
    HEALTH_PATH,
    MAX_REQUEST_BYTES,
} from "./container-protocol";

export interface ContainerHandlerOptions {
    sender: NotificationDelivery;
    /** `PKG_SERVER_APNS_SENDER_SECRET`, which the Worker presents as a bearer token. */
    secret: string;
}

/** The APNs Container's private interface; see container-protocol.ts for the contract. */
export function createContainerHandler({ sender, secret }: ContainerHandlerOptions) {
    const expected = digest(secret);

    return async (request: Request): Promise<Response> => {
        const { pathname } = new URL(request.url);
        if (pathname === HEALTH_PATH && request.method === "GET") {
            return Response.json({ status: "ok" });
        }
        if (pathname !== DELIVERIES_PATH) return problem(404, "Not found");
        if (request.method !== "POST") {
            return problem(405, "Method not allowed", { allow: "POST" });
        }
        if (!timingSafeEqual(digest(bearerOf(request)), expected)) {
            return problem(401, "The sender secret is missing or wrong");
        }
        if (request.headers.get("content-type")?.split(";")[0]?.trim() !== "application/json") {
            return problem(415, "The body must be JSON");
        }
        const text = await readBounded(request, MAX_REQUEST_BYTES);
        if (text === undefined) return problem(413, "The body is too large");

        const parsed = deliveriesRequest.safeParse(parseJson(text));
        if (!parsed.success) return problem(400, "The body is not a list of deliveries");
        return Response.json({ results: await sender.send(parsed.data.deliveries) });
    };
}

function bearerOf(request: Request): string {
    const authorization = request.headers.get("authorization") ?? "";
    return authorization.startsWith("Bearer ") ? authorization.slice("Bearer ".length) : "";
}

function digest(value: string): Buffer {
    return createHash("sha256").update(value).digest();
}

/** The body as text, or undefined once it exceeds `limit` bytes; never buffers past the limit. */
async function readBounded(request: Request, limit: number): Promise<string | undefined> {
    if (request.body === null) return "";
    const chunks: Uint8Array[] = [];
    let size = 0;
    for await (const chunk of request.body) {
        size += chunk.byteLength;
        if (size > limit) return undefined;
        chunks.push(chunk);
    }
    return Buffer.concat(chunks).toString("utf8");
}

function parseJson(text: string): unknown {
    try {
        return JSON.parse(text);
    } catch {
        return undefined;
    }
}

function problem(status: number, title: string, headers: Record<string, string> = {}): Response {
    return new Response(JSON.stringify({ type: "about:blank", title, status }), {
        status,
        headers: { "content-type": "application/problem+json", ...headers },
    });
}
