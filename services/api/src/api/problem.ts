/** The stable codes the API adds to server-core's refusals. */
export type ApiProblemCode =
    | "request.malformed"
    | "request.unsupported-media-type"
    | "request.length-required"
    | "request.too-large"
    | "auth.unauthenticated"
    | "auth.forbidden"
    | "auth.cross-origin"
    | "resource.not-found"
    | "rate-limited"
    | "server.error"
    | "server.unavailable";

export type ProblemBody = {
    type: string;
    title: string;
    status: number;
    detail: string;
    code: string;
};

/** The problem `type` URI for a code: urn:pkg-server:problem:<code>. */
export function problemType(code: string): string {
    return `urn:pkg-server:problem:${code}`;
}

export function problemBody(
    status: number,
    code: string,
    title: string,
    detail: string,
): ProblemBody {
    return { type: problemType(code), title, status, detail, code };
}

/**
 * An RFC 9457 problem response for middleware and app-level errors. Handlers answer documented
 * errors through the generated routes instead, so their bodies are checked against openapi.json.
 */
export function problem(
    status: number,
    code: string,
    title: string,
    detail: string,
    headers: Record<string, string> = {},
): Response {
    return new Response(JSON.stringify(problemBody(status, code, title, detail)), {
        status,
        headers: { ...headers, "Content-Type": "application/problem+json" },
    });
}
