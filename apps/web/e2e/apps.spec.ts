import { request as playwrightRequest } from "@playwright/test";

import { expect, test } from "./support/fixtures";
import { appGroupIds, createGroup } from "./support/groups";
import { publishFixture } from "./support/publish";
import { SERVER_SETTINGS } from "./support/servers";

// An administrator's view of an app's builds and who can download it (README "Administration"):
// the administrator publishes a fixture app twice through the API, then manages it in the browser.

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
    const team = SERVER_SETTINGS.PKG_SERVER_PKG_TEAM_ID;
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

test("the apps list leads to an app's builds, with every fact about the current one", async ({
    page,
}) => {
    await page.goto("/settings/apps");
    const entry = page.getByRole("link", { name: /Boxie/ });
    await expect(entry).toContainText("Current build 1.1 (101)");
    await expect(entry).toContainText("All members");
    await entry.click();

    await expect(page).toHaveURL(`/settings/apps/${appId}`);
    await expect(page.getByRole("heading", { name: "Boxie", level: 1 })).toBeVisible();
    const builds = page.getByRole("list", { name: "Builds" });
    const current = builds.getByRole("listitem").filter({ hasText: "1.1 (101)" });
    await expect(current.locator("summary").first()).toContainText("Current");
    await expect(current.getByText("Faster photo sync.")).toBeVisible();
    await expect(current.getByText("iOS 17.0 or later")).toBeVisible();
    await expect(current.getByText("Development")).toBeVisible();
    await expect(current.getByText("Profile expires")).toBeVisible();
    await expect(current.getByText(/Registered devices \(\d+\)/)).toBeVisible();
    await expect(
        page.getByRole("region", { name: "Members’ latest reported builds" }),
    ).toBeVisible();
});

test("an administrator who chose against a stale current build is told and sees the latest", async ({
    page,
    request,
}) => {
    await page.goto(`/settings/apps/${appId}`);
    const builds = page.getByRole("list", { name: "Builds" });
    const older = builds.getByRole("listitem").filter({ hasText: "1.0 (100)" });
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
    await expect(page.getByRole("alert")).toContainText(
        "Someone changed the current build since this page loaded.",
    );
    await expect(older.locator("summary").first()).toContainText("Current");
});

test("making a build current changes what members get", async ({ page, request }) => {
    await page.goto(`/settings/apps/${appId}`);
    const newer = page
        .getByRole("list", { name: "Builds" })
        .getByRole("listitem")
        .filter({ hasText: "1.1 (101)" });
    await newer.locator("summary").first().click();
    await newer.getByRole("button", { name: "Make current" }).click();

    await expect(
        page.getByRole("status").filter({ hasText: "The current build was changed." }),
    ).toBeVisible();
    await expect(newer.locator("summary").first()).toContainText("Current");
    expect((await (await request.get(`/api/apps/${appId}`)).json()).current.build).toBe("101");
});

test("withdrawing a build stops new installations of it", async ({ page, request }) => {
    await page.goto(`/settings/apps/${appId}`);
    const older = page
        .getByRole("list", { name: "Builds" })
        .getByRole("listitem")
        .filter({ hasText: "1.0 (100)" });
    await older.locator("summary").first().click();
    await older.getByRole("button", { name: "Withdraw" }).click();
    const dialog = page.getByRole("dialog");
    await expect(dialog).toContainText("Copies already installed keep working.");
    await dialog.getByRole("button", { name: "Withdraw build" }).click();

    await expect(
        page.getByRole("status").filter({ hasText: "The build was withdrawn." }),
    ).toBeVisible();
    await expect(older.locator("summary").first()).toContainText("Withdrawn");
    const grant = await request.post(`/api/artifacts/${firstBuild}/installation-grants`);
    expect(grant.ok()).toBe(false);
});

test("an administrator chooses who can download an app: all members, some groups or administrators", async ({
    page,
    request,
}) => {
    const testers = await createGroup(request, "Boxie Testers");
    await page.goto(`/settings/apps/${appId}`);
    const access = page.getByRole("region", { name: "Who can download" });
    const allMembers = access.getByRole("radio", { name: "All members", exact: true });
    const someGroups = access.getByRole("radio", { name: "Only members of these groups" });
    const administrators = access.getByRole("radio", { name: "Administrators only" });
    const boxieTesters = access.getByRole("checkbox", { name: "Boxie Testers", exact: true });
    await expect(access).toContainText("All members can see and download Boxie");
    await expect(allMembers).toBeChecked();
    // The custom groups are offered only with their choice, so All members never joins them.
    await expect(boxieTesters).toBeHidden();

    // That choice needs at least one group.
    await someGroups.check();
    await expect(boxieTesters).toBeVisible();
    await access.getByRole("button", { name: "Save" }).click();
    await expect(access.getByRole("alert")).toContainText("Check at least one group");
    await expect(someGroups).toBeChecked();
    expect(await appGroupIds(request, appId)).toEqual(["all-members"]);

    await boxieTesters.check();
    await access.getByRole("button", { name: "Save" }).click();
    await expect(
        page.getByRole("status").filter({ hasText: "Who can download Boxie was saved." }),
    ).toBeVisible();
    await expect(access).toContainText("Members of Boxie Testers can see and download Boxie");
    await expect(someGroups).toBeChecked();
    await expect(boxieTesters).toBeChecked();
    expect(await appGroupIds(request, appId)).toEqual([testers]);
    await page.goto("/settings/apps");
    await expect(page.getByRole("link", { name: /Boxie/ })).toContainText("Boxie Testers");

    // Administrators only leaves the app with no group; it never falls back to All members.
    await page.goto(`/settings/apps/${appId}`);
    await administrators.check();
    await access.getByRole("button", { name: "Save" }).click();
    await expect(access).toContainText("Only administrators can see and download Boxie");
    await expect(administrators).toBeChecked();
    expect(await appGroupIds(request, appId)).toEqual([]);
    await page.goto("/settings/apps");
    await expect(page.getByRole("link", { name: /Boxie/ })).toContainText("Administrators only");

    // Back to all members, which takes All members alone, whatever groups are still checked.
    await page.goto(`/settings/apps/${appId}`);
    await someGroups.check();
    await boxieTesters.check();
    await allMembers.check();
    await access.getByRole("button", { name: "Save" }).click();
    await expect(access).toContainText("All members can see and download Boxie");
    expect(await appGroupIds(request, appId)).toEqual(["all-members"]);
});
