import { describe, expect, test } from "vitest";

import { withPageHeaders } from "./headers";

describe("withPageHeaders", () => {
    test("keeps pages out of caches, frames and referrers", () => {
        const response = withPageHeaders(
            new Response("<html></html>", { headers: { "content-type": "text/html" } }),
        );

        expect(Object.fromEntries(response.headers)).toMatchObject({
            "referrer-policy": "no-referrer",
            "cache-control": "private, no-store",
            "content-security-policy": "frame-ancestors 'none'",
            "x-content-type-options": "nosniff",
            "x-frame-options": "DENY",
        });
    });

    test("keeps a redirect's status and location", async () => {
        const response = withPageHeaders(
            new Response(null, { status: 307, headers: { location: "/sign-in?redirect=%2F" } }),
        );

        expect(response.status).toBe(307);
        expect(response.headers.get("location")).toBe("/sign-in?redirect=%2F");
        expect(response.headers.get("referrer-policy")).toBe("no-referrer");
    });
});
