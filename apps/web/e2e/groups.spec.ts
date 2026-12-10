import { adminApi } from "./support/clients";
import { expect, test } from "./support/fixtures";
import { appGroupIds, createGroup, groupAddresses, setAppGroups } from "./support/groups";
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
// A second custom group, so an app can have a custom group other than the one under test.
let owlsId: string;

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
    owlsId = await createGroup(admin, "Night Owls");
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

test("a group's page adds apps, asking before it limits one all members have, and removes them", async ({
    page,
    request,
}) => {
    await setAppGroups(request, lanternId, [owlsId]);
    await page.goto(`/settings/groups/${groupId}`);
    const add = page.getByRole("form", { name: "Add an app" });
    const choice = add.getByRole("combobox", { name: "App" });

    // Adding an app to a custom group keeps its other custom groups, without asking.
    await expect(choice.getByRole("option", { name: "Lantern" })).toHaveCount(1);
    await choice.selectOption({ label: "Lantern" });
    await add.getByRole("button", { name: "Add" }).click();
    await expect(page.getByRole("status")).toContainText("Lantern was added");
    expect((await appGroupIds(request, lanternId)).sort()).toEqual([owlsId, groupId].sort());
    // An app already in the group is not offered again.
    await expect(choice.getByRole("option", { name: "Lantern" })).toHaveCount(0);

    // Kite is all members': adding it asks first, then limits it to this group alone.
    await choice.selectOption({ label: "Kite" });
    await add.getByRole("button", { name: "Add" }).click();
    const confirm = page.getByRole("region", { name: `Limit Kite to ${RENAMED}?` });
    await expect(confirm).toContainText(`Members outside ${RENAMED} lose Kite`);
    expect(await appGroupIds(request, kiteId)).toEqual(["all-members"]);
    await confirm.getByRole("button", { name: `Limit to ${RENAMED}` }).click();
    await expect(page.getByRole("status")).toContainText("Kite was added");
    await expect(confirm).toHaveCount(0);
    expect(await appGroupIds(request, kiteId)).toEqual([groupId]);

    // Lantern keeps Night Owls, so removing this group asks nothing.
    const apps = page.getByRole("list", { name: "Apps", exact: true });
    const lantern = apps.getByRole("listitem").filter({ hasText: "Lantern" });
    await lantern.getByRole("button", { name: "Remove" }).click();
    await expect(page.getByRole("status")).toContainText("Lantern was removed");
    expect(await appGroupIds(request, lanternId)).toEqual([owlsId]);

    // Kite has no other group: removing this one asks first, saying who keeps it.
    const kite = apps.getByRole("listitem").filter({ hasText: "Kite" });
    await kite.getByRole("button", { name: "Remove" }).click();
    const dialog = page.getByRole("dialog", { name: `Remove Kite from ${RENAMED}?` });
    await expect(dialog).toContainText("administrators only");
    await dialog.getByRole("button", { name: "Remove" }).click();
    await expect(page.getByRole("status")).toContainText("Kite was removed");
    expect(await appGroupIds(request, kiteId)).toEqual([]);
});

test("removing an app whose other group went since the page loaded asks first", async ({
    page,
    request,
}) => {
    await setAppGroups(request, lanternId, [owlsId, groupId]);
    await page.goto(`/settings/groups/${groupId}`);
    // Another administrator takes Lantern out of Night Owls after this page loaded, when removing
    // Lantern from this group still left it a group.
    await setAppGroups(request, lanternId, [groupId]);

    const lantern = page
        .getByRole("list", { name: "Apps", exact: true })
        .getByRole("listitem")
        .filter({ hasText: "Lantern" });
    await lantern.getByRole("button", { name: "Remove" }).click();
    const confirm = page.getByRole("region", { name: `Remove Lantern from ${RENAMED}?` });
    await expect(confirm).toContainText("administrators only");
    expect(await appGroupIds(request, lanternId)).toEqual([groupId]);
    await confirm.getByRole("button", { name: "Remove" }).click();
    await expect(page.getByRole("status")).toContainText("Lantern was removed");
    expect(await appGroupIds(request, lanternId)).toEqual([]);
});

test("a group's page lists its apps and marks each one it is the only group of", async ({
    page,
    request,
}) => {
    await setAppGroups(request, lanternId, [groupId]);
    await setAppGroups(request, kiteId, [owlsId, groupId]);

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
    expect(await appGroupIds(request, kiteId)).toEqual([owlsId]);
    expect((await request.get(`/settings/groups/${groupId}`)).status()).toBe(404);
});

test("All members lists every invited or active address and its apps, and only its apps change", async ({
    page,
    request,
}) => {
    await page.goto("/settings/groups");
    await page.getByRole("link", { name: /All members/ }).click();

    await expect(page).toHaveURL("/settings/groups/all-members");
    await expect(page.getByRole("heading", { name: "All members", level: 1 })).toBeVisible();
    await expect(page.getByText("can’t be renamed or deleted")).toBeVisible();
    await expect(
        page
            .getByRole("list", { name: "Addresses" })
            .getByRole("listitem")
            .filter({ hasText: INVITED }),
    ).toContainText("Invited");
    const apps = page.getByRole("list", { name: "Apps", exact: true });
    await expect(apps).not.toContainText("Kite");
    await expect(apps).not.toContainText("Lantern");
    await expect(page.getByRole("form", { name: "Name and description" })).toHaveCount(0);
    await expect(page.getByRole("form", { name: "Add an address" })).toHaveCount(0);
    await expect(
        page.getByRole("list", { name: "Addresses" }).getByRole("button", { name: "Remove" }),
    ).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Delete group" })).toHaveCount(0);

    // Its apps change: an app with custom groups leaves them, after asking which.
    const add = page.getByRole("form", { name: "Add an app" });
    await add.getByRole("combobox", { name: "App" }).selectOption({ label: "Kite" });
    await add.getByRole("button", { name: "Add" }).click();
    const confirm = page.getByRole("region", { name: "Give Kite to all members?" });
    await expect(confirm).toContainText("Night Owls");
    expect(await appGroupIds(request, kiteId)).toEqual([owlsId]);
    // Another administrator adds Kite to a group the question didn't name: it asks again.
    const larks = await createGroup(request, "Larks");
    await setAppGroups(request, kiteId, [owlsId, larks]);
    await confirm.getByRole("button", { name: "Give to all members" }).click();
    await expect(confirm).toContainText("Larks");
    await expect(confirm).toContainText("changed");
    expect((await appGroupIds(request, kiteId)).sort()).toEqual([owlsId, larks].sort());
    await confirm.getByRole("button", { name: "Give to all members" }).click();
    await expect(page.getByRole("status")).toContainText("Kite was added");
    expect(await appGroupIds(request, kiteId)).toEqual(["all-members"]);

    // An app with no group joins at once.
    await add.getByRole("combobox", { name: "App" }).selectOption({ label: "Lantern" });
    await add.getByRole("button", { name: "Add" }).click();
    await expect(page.getByRole("status")).toContainText("Lantern was added");
    expect(await appGroupIds(request, lanternId)).toEqual(["all-members"]);
    await expect(
        apps
            .getByRole("listitem")
            .filter({ hasText: "Kite" })
            .getByRole("button", { name: "Remove" }),
    ).toBeVisible();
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
