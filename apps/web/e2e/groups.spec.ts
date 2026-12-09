import { adminApi } from "./support/clients";
import { expect, test } from "./support/fixtures";
import { appGroupIds, groupAddresses, setAppGroups } from "./support/groups";
import { invitationLink, join } from "./support/members";
import { publishFixture } from "./support/publish";
import { SERVER_SETTINGS } from "./support/servers";

// The groups that decide who may download each app (README "Administration"). The administrator
// manages groups in the browser; the apps and addresses they apply to are set up through the API.

test.describe.configure({ mode: "serial" });

const GROUP = "Beta Testers";
const RENAMED = "Early Birds";
const INVITED = "sam@example.test";
let lanternId: string;
let kiteId: string;
let groupId: string;

test.use({
    storageState: async ({}, use, testInfo) => use(testInfo.project.metadata.adminState as string),
});

test.beforeAll(async ({ baseURL }, testInfo) => {
    const admin = await adminApi(baseURL!, testInfo);
    const team = SERVER_SETTINGS.PKG_SERVER_PKG_TEAM_ID;
    const release = { version: "1.0", build: "1" };
    ({ appId: lanternId } = await publishFixture(admin, team, {
        name: "Lantern",
        bundleId: "com.example.lantern",
        ...release,
    }));
    ({ appId: kiteId } = await publishFixture(admin, team, {
        name: "Kite",
        bundleId: "com.example.kite",
        ...release,
    }));
    await invitationLink(admin, INVITED);
    await admin.dispose();
});

test("the groups page lists All members first, marked built-in, with its addresses and apps", async ({
    page,
}) => {
    await page.goto("/settings");
    await page
        .getByRole("navigation", { name: "Settings" })
        .getByRole("link", { name: "Groups" })
        .click();

    await expect(page).toHaveURL("/settings/groups");
    await expect(page.getByRole("heading", { name: "Groups", level: 1 })).toBeVisible();
    const first = page.getByRole("list", { name: "Groups" }).getByRole("listitem").first();
    await expect(first).toContainText("All members");
    await expect(first).toContainText("Built-in");
    // At least the administrator and the invited address; at least Lantern and Kite.
    await expect(first).toContainText(/\d+ addresses/);
    await expect(first).toContainText(/\d+ apps/);
});

test("an administrator creates a group, and a name another group has in any case is refused", async ({
    page,
}) => {
    await page.goto("/settings/groups");
    const form = page.getByRole("form", { name: "New group" });
    await form.getByLabel("Name", { exact: true }).fill(GROUP);
    await form.getByLabel("Description", { exact: true }).fill("Early builds");
    await form.getByRole("button", { name: "Create group" }).click();

    await expect(page.getByRole("heading", { name: GROUP, level: 1 })).toBeVisible();
    await expect(
        page.getByRole("status").filter({ hasText: "The group was created." }),
    ).toBeVisible();
    groupId = new URL(page.url()).pathname.split("/").at(-1)!;
    expect(groupId).not.toBe("");

    await page.goto("/settings/groups");
    const groups = page.getByRole("list", { name: "Groups" });
    const row = groups.getByRole("listitem").filter({ hasText: GROUP });
    await expect(row).toContainText("Early builds");
    await expect(row).toContainText("0 addresses");
    await expect(row).toContainText("0 apps");

    for (const taken of [GROUP.toLowerCase(), "  ALL MEMBERS "]) {
        await form.getByLabel("Name", { exact: true }).fill(taken);
        await form.getByRole("button", { name: "Create group" }).click();
        await expect(form.getByLabel("Name", { exact: true })).toHaveAccessibleDescription(
            /already has this name/,
        );
        await expect(form.getByLabel("Name", { exact: true })).toHaveValue(taken);
    }
    await expect(groups.getByRole("listitem").filter({ hasText: /beta testers/i })).toHaveCount(1);
});

test("a group's page renames it and changes its description, refusing a name that's taken", async ({
    page,
}) => {
    await page.goto(`/settings/groups/${groupId}`);
    const details = page.getByRole("form", { name: "Name and description" });
    await details.getByLabel("Name", { exact: true }).fill("all Members");
    await details.getByRole("button", { name: "Save" }).click();
    await expect(details.getByLabel("Name", { exact: true })).toHaveAccessibleDescription(
        /already has this name/,
    );
    await expect(page.getByRole("heading", { name: GROUP, level: 1 })).toBeVisible();

    await details.getByLabel("Name", { exact: true }).fill(RENAMED);
    await details.getByLabel("Description", { exact: true }).fill("The first to try new builds");
    await details.getByRole("button", { name: "Save" }).click();

    await expect(
        page.getByRole("status").filter({ hasText: "The group was saved." }),
    ).toBeVisible();
    await expect(page.getByRole("heading", { name: RENAMED, level: 1 })).toBeVisible();
    await expect(page.getByText("The first to try new builds").first()).toBeVisible();
});

test("an invited address joins a group before it joins the server, and leaves it", async ({
    page,
    request,
}) => {
    await page.goto(`/settings/groups/${groupId}`);
    const add = page.getByRole("form", { name: "Add an address" });
    const email = add.getByLabel("Email address");
    await email.fill("nobody@example.test");
    await add.getByRole("button", { name: "Add" }).click();
    await expect(email).toHaveAccessibleDescription(/isn’t on the allow list/);

    await email.fill(INVITED);
    await add.getByRole("button", { name: "Add" }).click();
    await expect(
        page.getByRole("status").filter({ hasText: "The address was added." }),
    ).toBeVisible();
    const row = page
        .getByRole("list", { name: "Addresses" })
        .getByRole("listitem")
        .filter({ hasText: INVITED });
    await expect(row).toContainText("Invited");
    expect(await groupAddresses(request, groupId)).toEqual([INVITED]);

    await row.getByRole("button", { name: "Remove" }).click();
    await expect(
        page.getByRole("status").filter({ hasText: "The address was removed from the group." }),
    ).toBeVisible();
    await expect(row).toHaveCount(0);
    expect(await groupAddresses(request, groupId)).toEqual([]);
});

test("a group's page lists its apps and marks each one it is the only group of", async ({
    page,
    request,
}) => {
    await setAppGroups(request, lanternId, [groupId]);
    await setAppGroups(request, kiteId, ["all-members", groupId]);

    await page.goto(`/settings/groups/${groupId}`);
    const apps = page.getByRole("list", { name: "Apps", exact: true });
    const lantern = apps.getByRole("listitem").filter({ hasText: "Lantern" });
    const kite = apps.getByRole("listitem").filter({ hasText: "Kite" });
    await expect(lantern).toContainText("Only group");
    await expect(kite).toBeVisible();
    await expect(kite).not.toContainText("Only group");
    await lantern.getByRole("link", { name: /Lantern/ }).click();
    await expect(page).toHaveURL(`/settings/apps/${lanternId}`);
});

test("deleting a group asks first and leaves the apps it was the only group of to administrators", async ({
    page,
    request,
}) => {
    await page.goto(`/settings/groups/${groupId}`);
    await page.getByRole("button", { name: "Delete group" }).click();
    const dialog = page.getByRole("dialog", { name: `Delete ${RENAMED}?` });
    await expect(dialog).toContainText("2 apps");
    await expect(dialog).toContainText("Lantern");
    await expect(dialog).not.toContainText("Kite");
    await expect(dialog).toContainText("administrators only");
    await dialog.getByRole("button", { name: "Delete group" }).click();

    await expect(page).toHaveURL(/^[^?]*\/settings\/groups\?done=deleted$/);
    const notice = page.getByRole("status");
    await expect(notice).toContainText(`${RENAMED} was deleted.`);
    await expect(notice).toContainText("Lantern");
    await expect(notice).not.toContainText("Kite");
    await expect(page.getByRole("list", { name: "Groups" })).not.toContainText(RENAMED);
    // The app it was the only group of never falls back to All members.
    expect(await appGroupIds(request, lanternId)).toEqual([]);
    expect(await appGroupIds(request, kiteId)).toEqual(["all-members"]);
    expect((await request.get(`/settings/groups/${groupId}`)).status()).toBe(404);
});

test("All members lists every invited or active address and its apps, and can't be changed", async ({
    page,
}) => {
    await page.goto("/settings/groups");
    await page.getByRole("link", { name: /All members/ }).click();

    await expect(page).toHaveURL("/settings/groups/all-members");
    await expect(page.getByRole("heading", { name: "All members", level: 1 })).toBeVisible();
    await expect(page.getByText("can’t be renamed, deleted or changed")).toBeVisible();
    await expect(
        page
            .getByRole("list", { name: "Addresses" })
            .getByRole("listitem")
            .filter({ hasText: INVITED }),
    ).toContainText("Invited");
    const apps = page.getByRole("list", { name: "Apps", exact: true });
    await expect(apps).toContainText("Kite");
    await expect(apps).not.toContainText("Lantern");
    await expect(page.getByRole("form", { name: "Name and description" })).toHaveCount(0);
    await expect(page.getByRole("form", { name: "Add an address" })).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Remove" })).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Delete group" })).toHaveCount(0);
});

test("a member who is not an administrator gets the not-found page", async ({
    browser,
    baseURL,
}, testInfo) => {
    const admin = await adminApi(baseURL!, testInfo);
    const link = await invitationLink(admin, "kai@example.test");
    await admin.dispose();
    const member = await (await browser.newContext({ storageState: undefined })).newPage();
    await join(member, link, "Kai Example");

    for (const path of ["/settings/groups", "/settings/groups/all-members"]) {
        const response = await member.goto(path);
        expect(response?.status(), path).toBe(404);
        await expect(member.getByRole("heading", { name: "This page isn’t here" })).toBeVisible();
    }
    expect((await member.request.get("/api/groups")).status()).toBe(403);
    await member.context().close();
});
