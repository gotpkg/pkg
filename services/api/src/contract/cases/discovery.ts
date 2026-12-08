import { expect, it } from "vitest";

import type { OpenStore } from "../index";

import { STORE_ORIGIN } from "../harness";

export function discoveryCases(open: OpenStore): void {
    it("answers health and discovery before sign-in, from configuration only", async () => {
        const store = await open();
        const client = store.anonymous();
        const health = await client.get("/api/health");
        expect(health.status).toBe(200);
        expect(await health.json()).toMatchObject({ status: "ok" });

        const discovery = await client.request("GET", "/api/store", {
            headers: { "X-Forwarded-Host": "evil.example", "X-Forwarded-Proto": "http" },
        });
        expect(discovery.status).toBe(200);
        const body = (await discovery.json()) as Record<string, unknown>;
        expect(body).toMatchObject({
            origin: STORE_ORIGIN,
            protocolVersions: [1],
            updateProtocolVersions: [1],
            oauth: {
                issuer: `${STORE_ORIGIN}/api/auth`,
                audience: `${STORE_ORIGIN}/api`,
                ios: { clientId: "pkg-ios", redirectUri: "pkg-store://oauth/callback" },
                cli: { clientId: "pkg-cli" },
            },
        });
    });

    it("serves the canonical document with the store's operations and Better Auth's", async () => {
        const store = await open();
        const response = await store.anonymous().get("/api/openapi.json");
        expect(response.status).toBe(200);
        const document = (await response.json()) as { paths: Record<string, unknown> };
        expect(Object.keys(document.paths)).toEqual(
            expect.arrayContaining([
                "/apps",
                "/updates/v1/check",
                "/auth/invitation/accept",
                "/auth/oauth2/token",
            ]),
        );
        expect(Object.keys(document.paths)).not.toContain("/auth/sign-up/email");
    });

    it("keeps every private operation behind a credential", async () => {
        const store = await open();
        const client = store.anonymous();
        for (const path of [
            "/api/me",
            "/api/apps",
            "/api/members",
            "/api/me/installations",
            "/api/notifications/failures",
        ]) {
            const response = await client.get(path);
            expect(response.status, path).toBe(401);
            expect(response.headers.get("Content-Type")).toContain("application/problem+json");
            expect(await response.json()).toMatchObject({
                code: "auth.unauthenticated",
                status: 401,
            });
        }
        const unknown = await client.get("/api/nothing-here");
        expect(unknown.status).toBe(404);
    });
}
