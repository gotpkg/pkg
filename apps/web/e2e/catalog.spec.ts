import { request as playwrightRequest } from "@playwright/test";

import { expect, openHydrated, test } from "./support/fixtures";
import { publishFixture } from "./support/publish";
import { STORE_SETTINGS } from "./support/stores";

// The administrator publishes a fixture app twice through the API; the catalog, app page,
// installation request and build administration then run in the browser.

const APP = { name: "Boxie", bundleId: "com.example.boxie" };
let appId: string;
let firstBuild: string;

test.describe.configure({ mode: "serial" });

test.use({
    storageState: async ({}, use, testInfo) => use(testInfo.project.metadata.adminState as string),
});

test.beforeAll(async ({ baseURL }, testInfo) => {
    const admin = await playwrightRequest.newContext({
        baseURL,
        storageState: testInfo.project.metadata.adminState as string,
    });
    const team = STORE_SETTINGS.STORE_PKG_TEAM_ID;
    ({ artifactId: firstBuild } = await publishFixture(admin, team, {
        ...APP,
        version: "1.0",
        build: "100",
    }));
    ({ appId } = await publishFixture(admin, team, {
        ...APP,
        version: "1.1",
        build: "101",
        notes: "Faster photo sync.",
    }));
    await admin.dispose();
});

test("the catalog lists the app with its current build and claims nothing about the member's copy", async ({
    page,
}) => {
    await page.goto("/");

    const entry = page.getByRole("link", { name: /Boxie/ });
    await expect(entry).toContainText("1.1 (101)");
    await expect(entry).not.toContainText("Update available");
    await entry.click();

    await expect(page.getByRole("heading", { name: "Boxie", level: 1 })).toBeVisible();
    const current = page.getByRole("region", { name: "Current build" });
    await expect(current.getByText("1.1 (101)")).toBeVisible();
    await expect(current.getByText("Faster photo sync.")).toBeVisible();
    await expect(current.getByText("iOS 17.0 or later")).toBeVisible();
    await expect(current.getByText("Development")).toBeVisible();
    await expect(current.getByText("Profile expires")).toBeVisible();
    await expect(
        current.getByText(
            "Installing this build replaces a copy of the same app already on your iPhone and keeps its data.",
        ),
    ).toBeVisible();
    await expect(current.getByText(/if iOS refuses the installation/)).toBeVisible();
});

test("requesting an installation hands iOS a grant and says it was requested", async ({
    page,
    baseURL,
}) => {
    await page.goto(`/apps/${appId}`);
    const current = page.getByRole("region", { name: "Current build" });
    await current.getByRole("button", { name: "Request installation" }).click();

    await expect(current.getByRole("heading", { name: "Installation requested" })).toBeVisible();
    await expect(current).not.toContainText(/\binstalled\b/i);
    const link = current.getByRole("link", { name: "Install again" });
    const itmsServices = new URL((await link.getAttribute("href"))!);
    expect(itmsServices.protocol).toBe("itms-services:");
    expect(itmsServices.searchParams.get("action")).toBe("download-manifest");
    const manifestUrl = itmsServices.searchParams.get("url")!;
    expect(manifestUrl.startsWith(`${baseURL}/dl/`)).toBe(true);

    // The manifest needs only the capability in its URL, not the browser's session.
    const anonymous = await playwrightRequest.newContext();
    const manifest = await anonymous.get(manifestUrl);
    expect(manifest.status()).toBe(200);
    expect(manifest.headers()["cache-control"]).toBe("private, no-store");
    expect(await manifest.text()).toContain(APP.bundleId);
    await anonymous.dispose();
});

test("an administrator who chose against a stale current build is told and sees the latest", async ({
    page,
    request,
}) => {
    await openHydrated(page, `/apps/${appId}`);
    const history = page.getByRole("region", { name: "Build history" });
    const older = history.getByRole("listitem").filter({ hasText: "1.0 (100)" });
    await older.locator("summary").first().click();
    await expect(older.getByRole("button", { name: "Make current" })).toBeVisible();

    // Someone else makes 1.0 current after this page loaded.
    const app = await (await request.get(`/api/apps/${appId}`)).json();
    expect(
        (
            await request.put(`/api/apps/${appId}/current`, {
                data: { artifactId: firstBuild, expectedCurrentArtifactId: app.current.id },
            })
        ).status(),
    ).toBe(200);

    await older.getByRole("button", { name: "Make current" }).click();
    await expect(older.getByRole("alert")).toContainText(
        "Someone changed the current build since this page loaded.",
    );
    await expect(page.getByRole("region", { name: "Current build" })).toContainText("1.0 (100)");
});

test("withdrawing a build stops new installations of it", async ({ page }) => {
    await openHydrated(page, `/apps/${appId}`);
    const history = page.getByRole("region", { name: "Build history" });
    const newer = history.getByRole("listitem").filter({ hasText: "1.1 (101)" });
    await newer.locator("summary").first().click();
    await newer.getByRole("button", { name: "Withdraw" }).click();
    const dialog = page.getByRole("alertdialog");
    await expect(dialog).toContainText("Copies already installed keep working.");
    await dialog.getByRole("button", { name: "Withdraw build" }).click();

    await expect(newer.locator("summary").first()).toContainText("Withdrawn");
    await expect(newer.getByRole("button", { name: "Request installation" })).toHaveCount(0);
});
