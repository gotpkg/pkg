import { describe, expect, it } from "vitest";

import type { OpenStore } from "../index";

import { STORE_ORIGIN } from "../harness";
import { approve, authorizationRequest, exchange, refresh, signInNative } from "../oauth";

export function oauthCases(open: OpenStore): void {
    describe("native and CLI sign-in", () => {
        it("issues tokens to pkg-ios through PKCE, consent and the exact callback", async () => {
            const store = await open();
            const admin = await store.bootstrapAdministrator();
            const request = await authorizationRequest("ios");
            const callback = await approve(admin.browser, request);
            expect(`${callback.protocol}//${callback.host}${callback.pathname}`).toBe(
                "pkg-store://oauth/callback",
            );
            expect(callback.searchParams.get("state")).toBe(request.state);
            expect(callback.searchParams.get("iss")).toBe(`${STORE_ORIGIN}/api/auth`);
            expect([...callback.searchParams.keys()].sort()).toEqual(["code", "iss", "state"]);

            const tokens = await exchange(store, request, callback.searchParams.get("code") ?? "");
            expect(tokens.status).toBe(200);
            const body = (await tokens.json()) as { access_token: string; refresh_token: string };
            expect(body.access_token.startsWith("pkga_")).toBe(true);
            expect(body.refresh_token.startsWith("pkgr_")).toBe(true);
            const me = await store.bearer(body.access_token).get("/api/me");
            expect(me.status).toBe(200);

            const reused = await exchange(store, request, callback.searchParams.get("code") ?? "");
            expect(reused.status).toBe(400);
        });

        it("asks for consent on every authorization", async () => {
            const store = await open();
            const admin = await store.bootstrapAdministrator();
            await signInNative(store, admin.browser, "ios");
            const again = await admin.browser.get((await authorizationRequest("ios")).url);
            expect(again.status).toBe(302);
            expect(new URL(again.headers.get("Location") ?? "", STORE_ORIGIN).pathname).toBe(
                "/oauth/consent",
            );
        });

        it("accepts the CLI's loopback callback on any port and nothing else", async () => {
            const store = await open();
            const admin = await store.bootstrapAdministrator();
            const tokens = await signInNative(store, admin.browser, "cli");
            expect((await store.bearer(tokens.accessToken).get("/api/me")).status).toBe(200);

            for (const redirect of [
                "http://127.0.0.1:9/other",
                "https://evil.example/callback",
                "pkg-store://oauth/callback",
            ]) {
                const request = await authorizationRequest("cli", { redirect_uri: redirect });
                const response = await admin.browser.get(request.url);
                const location = response.headers.get("Location") ?? "";
                expect(location.startsWith(redirect), redirect).toBe(false);
            }
        });

        it("refuses a code without the right PKCE verifier", async () => {
            const store = await open();
            const admin = await store.bootstrapAdministrator();
            const request = await authorizationRequest("ios");
            const callback = await approve(admin.browser, request);
            const response = await exchange(
                store,
                request,
                callback.searchParams.get("code") ?? "",
                { code_verifier: "x".repeat(64) },
            );
            expect(response.status).toBe(400);
        });

        it("rotates refresh tokens and refuses a rotated one", async () => {
            const store = await open();
            const admin = await store.bootstrapAdministrator();
            const tokens = await signInNative(store, admin.browser, "ios");
            const rotated = await refresh(store, "ios", tokens.refreshToken);
            expect(rotated.status).toBe(200);
            const next = (await rotated.json()) as { access_token: string; refresh_token: string };
            expect(next.refresh_token).not.toBe(tokens.refreshToken);
            expect((await store.bearer(next.access_token).get("/api/me")).status).toBe(200);
            const stale = await refresh(store, "ios", tokens.refreshToken);
            expect(stale.status).toBe(400);
        });

        it("refuses tokens issued without the store's API audience", async () => {
            const store = await open();
            const admin = await store.bootstrapAdministrator();
            const request = await authorizationRequest("ios", {
                resource: "https://other-store.example/api",
            });
            const response = await admin.browser.get(request.url);
            const location = new URL(
                response.headers.get("Location") ?? "about:blank",
                STORE_ORIGIN,
            );
            expect(location.pathname).not.toBe("/oauth/consent");
        });

        it("refuses another store's tokens", async () => {
            const first = await open();
            const admin = await first.bootstrapAdministrator();
            const tokens = await signInNative(first, admin.browser, "ios");
            const second = await open({ variables: { STORE_ORIGIN: "https://second.test" } });
            expect((await second.bearer(tokens.accessToken).get("/api/me")).status).toBe(401);
            expect((await refresh(second, "ios", tokens.refreshToken)).status).toBe(400);
        });

        it("refuses access tokens of revoked sessions' members and of unknown values", async () => {
            const store = await open();
            const admin = await store.bootstrapAdministrator();
            const tokens = await signInNative(store, admin.browser, "ios");
            const revoked = await store.anonymous().request("POST", "/api/auth/oauth2/revoke", {
                body: new URLSearchParams({ token: tokens.accessToken, client_id: "pkg-ios" }),
                headers: { "Content-Type": "application/x-www-form-urlencoded" },
            });
            expect(revoked.status).toBe(200);
            expect((await store.bearer(tokens.accessToken).get("/api/me")).status).toBe(401);
            expect((await store.bearer("pkga_not-a-token").get("/api/me")).status).toBe(401);
            expect((await store.bearer("not-even-prefixed").get("/api/me")).status).toBe(401);
        });
    });
}
