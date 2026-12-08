import { request as playwrightRequest } from "@playwright/test";

import { expect, test } from "./support/fixtures";
import { publishFixture } from "./support/publish";
import { STORE_SETTINGS } from "./support/stores";

// Before sign-in only the sign-in, join and password-reset pages render, and nothing private
// leaks through a page, a redirect or the API.

const APP_NAME = "Secret Garden";
let appId: string;

test.beforeAll(async ({ baseURL }, testInfo) => {
    const admin = await playwrightRequest.newContext({
        baseURL,
        storageState: testInfo.project.metadata.adminState as string,
    });
    ({ appId } = await publishFixture(admin, STORE_SETTINGS.STORE_PKG_TEAM_ID, {
        name: APP_NAME,
        bundleId: "com.example.secret-garden",
        version: "1.0",
        build: "1",
    }));
    await admin.dispose();
});

test("a private page redirects a visitor to sign-in without rendering anything private", async ({
    request,
}) => {
    for (const path of ["/", `/apps/${appId}`, "/profile", "/admin/members", "/get-pkg"]) {
        const response = await request.get(path, { maxRedirects: 0 });

        expect(response.status(), path).toBe(307);
        expect(response.headers().location, path).toBe(
            `/sign-in?redirect=${encodeURIComponent(path)}`,
        );
        expect(await response.text(), path).not.toContain(APP_NAME);
        expect(response.headers()["referrer-policy"], path).toBe("no-referrer");
    }
});

test("the sign-in page shows no catalog and is protected like every page", async ({ request }) => {
    const response = await request.get("/sign-in");

    expect(response.status()).toBe(200);
    expect(await response.text()).not.toContain(APP_NAME);
    expect(response.headers()).toMatchObject({
        "referrer-policy": "no-referrer",
        "cache-control": "private, no-store",
        "content-security-policy": "frame-ancestors 'none'",
        "x-content-type-options": "nosniff",
    });
});

test("the API refuses catalog data, artwork and downloads without a credential", async ({
    request,
}) => {
    for (const path of [
        "/api/apps",
        `/api/apps/${appId}`,
        `/api/apps/${appId}/releases`,
        "/api/me",
    ]) {
        const response = await request.get(path, { maxRedirects: 0 });

        expect(response.status(), path).toBe(401);
        expect(response.headers()["content-type"], path).toContain("application/problem+json");
        expect(await response.text(), path).not.toContain(APP_NAME);
    }
    const download = await request.get("/dl/not-a-grant/app.ipa", { maxRedirects: 0 });
    expect(download.status()).toBe(404);
    expect(download.headers().location).toBeUndefined();
});

test("public discovery names the store and nothing in it", async ({ request }) => {
    const store = await (await request.get("/api/store")).json();

    expect(store.name).toBe(STORE_SETTINGS.STORE_NAME);
    expect(JSON.stringify(store)).not.toContain(APP_NAME);
    expect((await request.get("/api/health")).status()).toBe(200);
});
