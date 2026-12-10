import { AppleDeveloperError } from "@gotpkg/server-core";
import { z } from "zod";

export const appStoreConnectOrigin = "https://api.appstoreconnect.apple.com";

/** How long one request may take before it counts as a transient failure. */
const timeoutMs = 30_000;

export interface AppleHttp {
    readonly fetch: typeof globalThis.fetch;
    readonly token: () => Promise<string>;
}

export interface AppleRequest {
    readonly method: "GET" | "POST" | "PATCH" | "DELETE";
    /** A path on App Store Connect's API, or an absolute URL on its origin (a page link). */
    readonly path: string;
    readonly body?: unknown;
}

const appleErrors = z.object({
    errors: z.array(z.object({ title: z.string().optional(), detail: z.string().optional() })),
});

/**
 * Sends one authenticated request and returns the response, which is 2xx. Unreachable, slow,
 * throttled and failing servers are transient failures; other refusals are permanent ones with
 * Apple's explanation. No failure carries the token.
 */
export async function appleRequest(http: AppleHttp, request: AppleRequest): Promise<Response> {
    const url = new URL(request.path, appStoreConnectOrigin);
    if (url.origin !== appStoreConnectOrigin) {
        throw new AppleDeveloperError("permanent", "App Store Connect linked to another host.");
    }
    const headers: Record<string, string> = {
        Authorization: `Bearer ${await http.token()}`,
        Accept: "application/json",
    };
    if (request.body !== undefined) headers["Content-Type"] = "application/json";
    // Called on its own: Workers' fetch throws "Illegal invocation" when called as a method.
    const { fetch } = http;
    let response: Response;
    try {
        response = await fetch(url, {
            method: request.method,
            headers,
            body: request.body === undefined ? null : JSON.stringify(request.body),
            redirect: "manual",
            signal: AbortSignal.timeout(timeoutMs),
        });
    } catch (error) {
        const timedOut = error instanceof Error && error.name === "TimeoutError";
        throw new AppleDeveloperError(
            "transient",
            timedOut
                ? `App Store Connect did not answer within ${timeoutMs / 1000} seconds.`
                : `App Store Connect could not be reached: ${error instanceof Error ? error.message : String(error)}`,
        );
    }
    if (response.ok) return response;
    throw await refusal(response);
}

async function refusal(response: Response): Promise<AppleDeveloperError> {
    const { status } = response;
    const transient = status === 408 || status === 429 || status >= 500;
    const body = appleErrors.safeParse(await response.json().catch(() => null));
    const [first] = body.success ? body.data.errors : [];
    const detail = first?.detail ?? first?.title ?? `App Store Connect answered ${status}.`;
    return new AppleDeveloperError(transient ? "transient" : "permanent", detail, status);
}

/** Reads a 2xx answer's JSON as `schema` says it is; anything else is a transient failure. */
export async function appleJson<T>(response: Response, schema: z.ZodType<T>): Promise<T> {
    const parsed = schema.safeParse(await response.json().catch(() => null));
    if (!parsed.success) {
        throw new AppleDeveloperError(
            "transient",
            "App Store Connect sent an answer the server could not read.",
            response.status,
        );
    }
    return parsed.data;
}

const links = z.object({ next: z.string().optional() }).optional();

/** Every resource of a list, following `links.next` until the last page. */
export async function appleList<T>(
    http: AppleHttp,
    path: string,
    resource: z.ZodType<T>,
): Promise<T[]> {
    const items: T[] = [];
    let next: string | undefined = path;
    while (next !== undefined) {
        const response = await appleRequest(http, { method: "GET", path: next });
        const body = await appleJson(response, z.object({ data: z.array(resource), links }));
        items.push(...body.data);
        next = body.links?.next;
    }
    return items;
}
