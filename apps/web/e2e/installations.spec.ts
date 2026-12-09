import { adminApi, bearerApi, pkgIosAccessToken } from "./support/clients";
import { expect, test } from "./support/fixtures";
import { publishFixture } from "./support/publish";
import { SERVER_SETTINGS } from "./support/servers";

// The member's own launch reports (README "Installations"). An app with pkg's update library
// reports the build it runs with the update credential pkg shares with it; this file sends that
// report the way the library does.

const APP = { name: "Reporter", bundleId: "com.example.reporter" };

test.use({
    storageState: async ({}, use, testInfo) => use(testInfo.project.metadata.adminState as string),
});

test.beforeAll(async ({ baseURL }, testInfo) => {
    const admin = await adminApi(baseURL!, testInfo);
    await publishFixture(admin, SERVER_SETTINGS.PKG_SERVER_PKG_TEAM_ID, {
        ...APP,
        version: "2.0",
        build: "200",
    });
    const pkg = await bearerApi(baseURL!, await pkgIosAccessToken(admin, baseURL!));
    const issued = await pkg.put("/api/clients/e2e-installations-iphone/update-credential");
    expect(issued.status(), await issued.text()).toBe(200);
    const { credential } = await issued.json();
    const app = await bearerApi(baseURL!, credential);
    const report = await app.post("/api/updates/v1/launch-reports", {
        data: {
            installationId: "e2e-reporter-install",
            teamId: SERVER_SETTINGS.PKG_SERVER_PKG_TEAM_ID,
            bundleId: APP.bundleId,
            version: "1.9",
            build: "190",
            osVersion: "26.1",
        },
    });
    expect(report.status(), await report.text()).toBe(204);
    await Promise.all([admin.dispose(), pkg.dispose(), app.dispose()]);
});

test("a launch report shows the build that ran, and the member can delete it", async ({ page }) => {
    await page.goto("/settings/installations");
    const report = page.getByRole("listitem").filter({ hasText: APP.name });
    await expect(report).toContainText("1.9 (190) on iOS 26.1");
    await expect(report).toContainText("First seen");
    await expect(report).toContainText("last seen");
    // 2.0 (200) is current, so the reported build is older.
    await expect(report).toContainText("Update available");

    await report.getByRole("button", { name: /^Delete/ }).click();
    await expect(
        page.getByRole("status").filter({ hasText: "The launch report was deleted." }),
    ).toBeVisible();
    await expect(report).toHaveCount(0);
    await page.reload();
    await expect(page.getByRole("heading", { name: "Installations" })).toBeVisible();
    await expect(page.getByRole("listitem").filter({ hasText: APP.name })).toHaveCount(0);
});
