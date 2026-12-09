const PAGE_HEADERS: Record<string, string> = {
    // Pages show installation links; no URL of theirs may leave in a Referer.
    "referrer-policy": "no-referrer",
    "cache-control": "private, no-store",
    "content-security-policy": "frame-ancestors 'none'",
    "x-frame-options": "DENY",
    "x-content-type-options": "nosniff",
};

/** A page response with the headers every page of the server carries. */
export function withPageHeaders(response: Response): Response {
    const headers = new Headers(response.headers);
    for (const [name, value] of Object.entries(PAGE_HEADERS)) {
        headers.set(name, value);
    }
    return new Response(response.body, {
        status: response.status,
        statusText: response.statusText,
        headers,
    });
}
