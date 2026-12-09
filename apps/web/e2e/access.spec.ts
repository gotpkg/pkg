import { request as playwrightRequest } from "@playwright/test";

import { expect, test } from "./support/fixtures";
import { publishFixture } from "./support/publish";
import { SERVER_SETTINGS } from "./support/servers";

// Before sign-in only the sign-in, join and password-reset pages render, and nothing private
// leaks through a page, a redirect or the API (README "Before sign-in").

const APP_NAME = "Secret Garden";
let appId: string;

test.beforeAll(async ({ baseURL }, testInfo) => {
    const admin = await playwrightRequest.newContext({
        baseURL,
        storageState: testInfo.project.metadata.adminState as string,
    });
    ({ appId } = await publishFixture(admin, SERVER_SETTINGS.PKG_SERVER_PKG_TEAM_ID, {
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
    for (const path of [
        "/",
        "/settings",
        "/settings/installations",
        "/settings/members",
        `/settings/apps/${appId}`,
    ]) {
        const response = await request.get(path, { maxRedirects: 0 });

        expect(response.status(), path).toBe(307);
        expect(response.headers().location, path).toBe(
            `/sign-in?redirect=${encodeURIComponent(path)}`,
        );
        expect(await response.text(), path).not.toContain(APP_NAME);
        expect(response.headers()["referrer-policy"], path).toBe("no-referrer");
    }
});

test("a form posted without a session goes to sign-in as a GET", async ({ request }) => {
    const response = await request.post("/settings", { form: { name: "x" }, maxRedirects: 0 });

    expect(response.status()).toBe(303);
    expect(response.headers().location).toBe(
        `/sign-in?redirect=${encodeURIComponent("/settings")}`,
    );
});

test("the sign-in page shows nothing private and is protected like every page", async ({
    request,
}) => {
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

test.describe("signed in", () => {
    test.use({
        storageState: async ({}, use, testInfo) =>
            use(testInfo.project.metadata.adminState as string),
    });

    test("a form posted from another origin is refused", async ({ request, baseURL }) => {
        const response = await request.post("/settings", {
            form: { intent: "name", name: "Mallory" },
            headers: { origin: "https://elsewhere.example" },
            maxRedirects: 0,
        });

        expect(response.status()).toBe(403);
        const me = await (await request.get("/api/me")).json();
        expect(me.name).not.toBe("Mallory");
        expect(new URL(baseURL!).origin).not.toBe("https://elsewhere.example");
    });

    test("the home page lists no apps for members", async ({ page }) => {
        await page.goto("/");

        await expect(page.getByRole("heading", { name: /^Get pkg/, level: 1 })).toBeVisible();
        await expect(page.getByText(APP_NAME)).toHaveCount(0);
    });
});

test("the API refuses app data, artwork and downloads without a credential", async ({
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

test("public discovery gives the server's origin and nothing in it", async ({
    request,
    baseURL,
}) => {
    const discovery = await (await request.get("/api/server")).json();

    expect(discovery.origin).toBe(baseURL);
    expect(discovery).not.toHaveProperty("name");
    expect(JSON.stringify(discovery)).not.toContain(APP_NAME);
    expect((await request.get("/api/health")).status()).toBe(200);
});
