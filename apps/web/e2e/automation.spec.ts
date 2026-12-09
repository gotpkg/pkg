import { adminApi, bearerApi } from "./support/clients";
import { expect, test } from "./support/fixtures";
import { publishFixture } from "./support/publish";
import { SERVER_SETTINGS } from "./support/servers";

// Publishing credentials for `pkg server publish` in CI (README "Administration").

const APP = { name: "Scoped App", bundleId: "com.example.scoped" };
const preflight = {
    teamId: SERVER_SETTINGS.PKG_SERVER_PKG_TEAM_ID,
    bundleId: APP.bundleId,
    version: "9.0",
    build: "900",
};

test.use({
    storageState: async ({}, use, testInfo) => use(testInfo.project.metadata.adminState as string),
});

test.beforeAll(async ({ baseURL }, testInfo) => {
    const admin = await adminApi(baseURL!, testInfo);
    await publishFixture(admin, SERVER_SETTINGS.PKG_SERVER_PKG_TEAM_ID, {
        ...APP,
        version: "1.0",
        build: "1",
    });
    await admin.dispose();
});

test("a credential's secret shows once, publishing works with it, and revoking it stops it", async ({
    page,
    baseURL,
}) => {
    await page.goto("/settings/automation");
    const form = page.getByRole("form", { name: "New credential" });
    await form.getByLabel("Name", { exact: true }).fill("CI publishing");
    await form.getByLabel("Expires after (days)").fill("30");
    await form.getByRole("checkbox", { name: APP.name }).check();
    await form.getByRole("button", { name: "Create credential" }).click();

    const issued = page.getByRole("status").filter({ hasText: "shown only once" });
    await expect(issued).toContainText("PKG_SERVER_TOKEN");
    const secret = (await issued
        .locator("code")
        .filter({ hasText: /^pkgp_/ })
        .textContent())!;
    const row = page.getByRole("listitem").filter({ hasText: "CI publishing" });
    await expect(row).toContainText(APP.name);
    const prefix = (await row.locator("code").textContent())!.replace(/…$/, "");
    expect(secret.startsWith(prefix)).toBe(true);
    expect(prefix.length).toBeLessThan(secret.length);

    const ci = await bearerApi(baseURL!, secret);
    const before = await ci.post("/api/publishing/preflight", { data: preflight });
    expect(before.status(), await before.text()).toBe(200);

    // Afterwards only the prefix is shown.
    await page.reload();
    await expect(row).toContainText(`${prefix}…`);
    expect(await page.content()).not.toContain(secret);

    await row.getByRole("button", { name: "Revoke" }).click();
    await page.getByRole("dialog").getByRole("button", { name: "Revoke" }).click();
    await expect(row).toContainText("Revoked");
    const after = await ci.post("/api/publishing/preflight", { data: preflight });
    expect(after.status()).toBe(401);
    await ci.dispose();
});
