import { adminApi, bearerApi, pkgIosAccessToken, runScheduledJobs } from "./support/clients";
import { expect, test } from "./support/fixtures";
import { invitationLink, join } from "./support/members";
import { publishFixture } from "./support/publish";
import { SCRIPTED_FAILURE } from "./support/scripted-notification-delivery";
import { SERVER_SETTINGS } from "./support/servers";

// Failed notification deliveries (README "Administration"). Both servers under test send
// notifications through the suite's scripted APNs, which refuses every delivery for good.

test.use({
    storageState: async ({}, use, testInfo) => use(testInfo.project.metadata.adminState as string),
});

test("a delivery APNs refused for good is listed for administrators", async ({
    page,
    baseURL,
    harness,
}, testInfo) => {
    const admin = await adminApi(baseURL!, testInfo);
    const pkg = await bearerApi(baseURL!, await pkgIosAccessToken(admin, baseURL!));
    const subscribed = await pkg.put("/api/clients/e2e-notifications-iphone/push-subscription", {
        data: {
            token: "ab".repeat(32),
            environment: "development",
            topic: SERVER_SETTINGS.PKG_SERVER_PKG_BUNDLE_ID,
        },
    });
    expect(subscribed.status(), await subscribed.text()).toBe(200);
    await publishFixture(admin, SERVER_SETTINGS.PKG_SERVER_PKG_TEAM_ID, {
        name: "Notified App",
        bundleId: "com.example.notified",
        version: "1.0",
        build: "1",
    });

    await expect(async () => {
        await runScheduledJobs(harness, admin);
        await page.goto("/settings/notifications");
        await expect(
            page
                .getByRole("listitem")
                .filter({ hasText: "Ada Admin" })
                .filter({ hasText: SCRIPTED_FAILURE }),
        ).not.toHaveCount(0, { timeout: 1000 });
    }).toPass({ timeout: 45_000 });
    await Promise.all([admin.dispose(), pkg.dispose()]);
});

test("a member who is not an administrator gets the not-found page", async ({
    browser,
    baseURL,
}, testInfo) => {
    const admin = await adminApi(baseURL!, testInfo);
    const link = await invitationLink(admin, "robin@example.test");
    await admin.dispose();
    const member = await (await browser.newContext()).newPage();
    await join(member, link, "Robin Example");

    const response = await member.goto("/settings/notifications");
    expect(response?.status()).toBe(404);
    await expect(member.getByRole("heading", { name: "This page isn’t here" })).toBeVisible();
    await expect(member.getByRole("list", { name: "Failed notifications" })).toHaveCount(0);
    expect((await member.request.get("/api/notifications/failures")).status()).toBe(403);
    await member.context().close();
});
