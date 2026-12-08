import { adminApi } from "./support/clients";
import { expect, test } from "./support/fixtures";
import { publishFixture } from "./support/publish";
import { STORE_SETTINGS } from "./support/stores";

// Installing pkg itself and connecting it to this store (README "Getting pkg"). pkg is the app
// whose team and bundle identifier are the store's STORE_PKG_TEAM_ID and STORE_PKG_BUNDLE_ID.

test.describe.configure({ mode: "serial" });

test.use({
    storageState: async ({}, use, testInfo) => use(testInfo.project.metadata.adminState as string),
});

test("before pkg is published, the page states its iOS requirement and offers only the connection", async ({
    page,
    baseURL,
}) => {
    await page.goto("/get-pkg");
    await expect(
        page.getByText(
            "pkg needs iOS 27.0 or later. iOS refuses to install it on an older version.",
        ),
    ).toBeVisible();
    await expect(page.getByText(/has not published an installable build of pkg yet/)).toBeVisible();
    await expect(page.getByRole("button", { name: "Request installation" })).toHaveCount(0);

    const connect = page.getByRole("link", { name: "Connect pkg to End-to-end Store" });
    await expect(connect).toHaveAttribute(
        "href",
        `pkg-store://connect?origin=${encodeURIComponent(baseURL!)}&protocol=1`,
    );
    await expect(page.locator("code").filter({ hasText: baseURL! })).toHaveText(baseURL!);
});

test("once pkg is published, the page requests its installation through a grant", async ({
    page,
    baseURL,
}, testInfo) => {
    const admin = await adminApi(baseURL!, testInfo);
    await publishFixture(admin, STORE_SETTINGS.STORE_PKG_TEAM_ID, {
        name: "pkg",
        bundleId: STORE_SETTINGS.STORE_PKG_BUNDLE_ID,
        version: "1.0",
        build: "1",
    });
    await admin.dispose();

    await page.goto("/get-pkg");
    await expect(page.getByText("pkg needs iOS 27.0 or later.", { exact: false })).toBeVisible();
    await expect(page.getByText("pkg 1.0 (1).", { exact: false })).toBeVisible();
    await page.getByRole("button", { name: "Request installation" }).click();

    await expect(page.getByRole("heading", { name: "Installation requested" })).toBeVisible();
    const itmsServices = new URL(
        (await page.getByRole("link", { name: "Install again" }).getAttribute("href"))!,
    );
    expect(itmsServices.protocol).toBe("itms-services:");
    expect(itmsServices.searchParams.get("url")!.startsWith(`${baseURL}/dl/`)).toBe(true);
    await expect(page.getByRole("link", { name: "Connect pkg to End-to-end Store" })).toBeVisible();
});
