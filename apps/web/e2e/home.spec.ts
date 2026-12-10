import { adminApi } from "./support/clients";
import { expect, test } from "./support/fixtures";
import { appGroupIds, createGroup } from "./support/groups";
import { publishFixture } from "./support/publish";
import { SERVER_SETTINGS } from "./support/servers";

// The home page installs pkg itself and connects it to this server (README "Getting pkg"). pkg is
// the app whose team and bundle identifier are the server's PKG_SERVER_PKG_TEAM_ID and
// PKG_SERVER_PKG_BUNDLE_ID. Only this file publishes it, so its app page is checked here too.

test.describe.configure({ mode: "serial" });

test.use({
    storageState: async ({}, use, testInfo) => use(testInfo.project.metadata.adminState as string),
});

const IOS_26_SAFARI =
    "Mozilla/5.0 (iPhone; CPU iPhone OS 18_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.1 Mobile/15E148 Safari/604.1";
const IOS_27_SAFARI =
    "Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/27.3 Mobile/15E148 Safari/604.1";

test("before pkg is published, the page states its iOS requirement and offers only the connection", async ({
    page,
    baseURL,
}) => {
    await page.goto("/");
    await expect(page.getByText("iOS 27 or later", { exact: true })).toBeVisible();
    await expect(page.getByText("pkg isn’t available on this server yet.")).toBeVisible();
    await expect(page.getByRole("button", { name: "Install pkg" })).toHaveCount(0);

    const connect = page.getByRole("link", { name: "Connect pkg" });
    await expect(connect).toHaveAttribute(
        "href",
        `pkg-server://connect?origin=${encodeURIComponent(baseURL!)}&protocol=1`,
    );
    await expect(page.locator("code").filter({ hasText: baseURL! })).toHaveText(baseURL!);

    // Hydration adopts the server's button rather than adding a second one beside it.
    await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
    const copy = page.getByRole("button", { name: "Copy address" });
    await expect(copy).toHaveCount(1);
    await expect(copy).toBeEnabled();
    await copy.click();
    await expect(page.getByRole("button", { name: "Copied" })).toHaveCount(1);
    expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(baseURL);
});

test("once pkg is published, the page requests its installation through a grant", async ({
    page,
    baseURL,
}, testInfo) => {
    const admin = await adminApi(baseURL!, testInfo);
    await publishFixture(admin, SERVER_SETTINGS.PKG_SERVER_PKG_TEAM_ID, {
        name: "pkg",
        bundleId: SERVER_SETTINGS.PKG_SERVER_PKG_BUNDLE_ID,
        version: "1.0",
        build: "1",
    });
    await admin.dispose();

    await page.goto("/");
    await expect(page.getByText("pkg 1.0 (1).", { exact: false })).toBeVisible();
    await page.getByRole("button", { name: "Install pkg" }).click();

    await expect(
        page.getByRole("status").filter({ hasText: "Installation requested" }),
    ).toBeVisible();
    await expect(page.locator("main")).not.toContainText(/\binstalled\b/i);
    const itmsServices = new URL(
        (await page.getByRole("link", { name: "Install again" }).getAttribute("href"))!,
    );
    expect(itmsServices.protocol).toBe("itms-services:");
    expect(itmsServices.searchParams.get("action")).toBe("download-manifest");
    expect(itmsServices.searchParams.get("url")!.startsWith(`${baseURL}/dl/`)).toBe(true);
    await expect(page.getByRole("heading", { name: "If pkg doesn’t arrive" })).toBeVisible();
    await expect(page.getByRole("link", { name: "Connect pkg" })).toBeVisible();

    // The request reached the page through a redirect, so reloading it asks for no other grant.
    const posts: string[] = [];
    page.on("request", request => {
        if (request.method() === "POST") posts.push(request.url());
    });
    await page.reload();
    await expect(page.getByRole("button", { name: "Install pkg" })).toBeVisible();
    expect(posts).toEqual([]);
});

test("pkg keeps All members, and its app page says why", async ({ page, request }) => {
    const { items } = await (await request.get("/api/apps?limit=100")).json();
    const pkg = items.find(
        (app: { teamId: string; bundleId: string }) =>
            app.teamId === SERVER_SETTINGS.PKG_SERVER_PKG_TEAM_ID &&
            app.bundleId === SERVER_SETTINGS.PKG_SERVER_PKG_BUNDLE_ID,
    );
    await page.goto(`/settings/apps/${pkg.id}`);
    const access = page.getByRole("region", { name: "Who can download" });
    const allMembers = access.getByRole("radio", { name: "All members", exact: true });
    await expect(allMembers).toBeChecked();
    await expect(
        access.getByRole("radio", { name: "Only members of these groups" }),
    ).toBeDisabled();
    await expect(access.getByRole("radio", { name: "Administrators only" })).toBeDisabled();
    await expect(access).toContainText("members install every other app through it");

    await access.getByRole("button", { name: "Save" }).click();
    await expect(
        page.getByRole("status").filter({ hasText: "Who can download pkg was saved." }),
    ).toBeVisible();
    await expect(allMembers).toBeChecked();
    expect(await appGroupIds(request, pkg.id)).toEqual(["all-members"]);

    // A custom group can't have pkg, which keeps All members alone, so its page doesn't offer it.
    const groupId = await createGroup(request, "Home Testers");
    await page.goto(`/settings/groups/${groupId}`);
    await expect(page.getByRole("region", { name: "Apps", exact: true })).toContainText(
        "pkg keeps All members",
    );
    await expect(page.getByRole("option", { name: "pkg", exact: true })).toHaveCount(0);

    // A form built by hand that adds it anyway, already agreeing that pkg leaves All members, gets
    // the server's refusal on the page, and pkg keeps All members.
    const refused = await page.request.post(`/settings/groups/${groupId}`, {
        form: { intent: "add-app", app: pkg.id, agreed: "all-members" },
        headers: { origin: new URL(page.url()).origin },
    });
    expect(refused.status()).toBe(200);
    expect(await refused.text()).toContain(
        "pkg must keep All members: members install every other app through it.",
    );
    expect(await appGroupIds(request, pkg.id)).toEqual(["all-members"]);

    // All members' own page offers no way to take pkg off it either.
    await page.goto("/settings/groups/all-members");
    const row = page
        .getByRole("list", { name: "Apps", exact: true })
        .getByRole("listitem")
        .filter({ hasText: "pkg" });
    await expect(row.getByRole("button", { name: "Remove" })).toHaveCount(0);
    await expect(row).toContainText("pkg keeps All members");
});

test.describe("on an iPhone that cannot run pkg", () => {
    test.use({ userAgent: IOS_26_SAFARI });

    test("the page says the device can't use the server and offers no installation", async ({
        page,
    }) => {
        await page.goto("/");
        await expect(page.getByRole("alert")).toContainText(
            "This device runs iOS 26. pkg needs iOS 27 or later",
        );
        await expect(page.getByRole("button", { name: "Install pkg" })).toHaveCount(0);
    });
});

test.describe("on an iPhone with iOS 27", () => {
    test.use({ userAgent: IOS_27_SAFARI });

    test("the page offers pkg", async ({ page }) => {
        await page.goto("/");
        await expect(page.getByRole("alert")).toHaveCount(0);
        await expect(page.getByRole("button", { name: "Install pkg" })).toBeEnabled();
    });
});
