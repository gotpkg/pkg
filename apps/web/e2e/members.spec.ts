import type { Browser, Page } from "@playwright/test";

import { expect, test } from "./support/fixtures";
import { createGroup, groupAddresses } from "./support/groups";
import { linkIn, mailCount, waitForMail } from "./support/mail";
import { accountLink } from "./support/members";
import { ADMIN_EMAIL } from "./support/servers";
import { totpCode } from "./support/totp";

// The allow list from the administrator's side, and a new member joining from an invitation link,
// enrolling an authenticator app and a password, and signing in each way.

test.describe.configure({ mode: "serial" });

const MEMBER = "noah@example.test";
const PASSWORD = "a long enough password";
let totpSecret = "";

test.use({
    storageState: async ({}, use, testInfo) => use(testInfo.project.metadata.adminState as string),
});

async function memberPage(browser: Browser): Promise<Page> {
    const context = await browser.newContext({ storageState: undefined });
    return context.newPage();
}

async function signInWithPassword(member: Page): Promise<void> {
    await member.goto("/sign-in");
    const form = member.getByRole("region", { name: "Sign in with a password" });
    await form.getByLabel("Your email address").fill(MEMBER);
    await form.getByLabel("Password", { exact: true }).fill(PASSWORD);
    await form.getByRole("button", { name: "Sign in" }).click();
    await form.getByLabel("Authentication code").fill(totpCode(totpSecret));
    await form.getByRole("button", { name: "Verify code" }).click();
    await expect(member.getByRole("heading", { name: /^Get pkg/, level: 1 })).toBeVisible();
}

test("an administrator adds an address and gets an invitation link to copy", async ({ page }) => {
    await page.goto("/settings/members");
    const form = page.getByRole("form", { name: "Add an address" });
    await form.getByLabel("Email address").fill(`  ${MEMBER.toUpperCase()} `);
    await form.getByText("Give me a link to copy").click();
    await form.getByRole("button", { name: "Add" }).click();

    const notice = page.getByRole("status").filter({ hasText: "Invitation link for" });
    await expect(notice).toContainText(`Invitation link for ${MEMBER}`);
    await expect(notice.locator("code")).toContainText("/join#token=");
    const row = page.getByRole("listitem").filter({ hasText: MEMBER });
    await expect(row).toContainText("Invited");
    await expect(row).toContainText("Member");
});

test("a new member joins from the link, then adds an authenticator app and a password", async ({
    page,
    browser,
}) => {
    await page.goto("/settings/members");
    const row = page.getByRole("listitem").filter({ hasText: MEMBER });
    await row.getByRole("button", { name: "Copy a new link" }).click();
    await page.getByRole("dialog").getByRole("button", { name: "Create link" }).click();
    const link = (await page.getByRole("status").locator("code").textContent())!;

    const member = await memberPage(browser);
    await member.goto(link);
    await member.getByLabel("Your name").fill("Noah Example");
    await member.getByRole("button", { name: "Join" }).click();

    await member
        .getByRole("link", { name: "Use a password and an authenticator app instead" })
        .click();
    await expect(member).toHaveURL("/settings/sign-in");
    const authenticator = member.getByRole("region", { name: "Authenticator app" });
    await authenticator.getByRole("button", { name: "Set up an authenticator app" }).click();
    await expect(
        authenticator.getByRole("img", { name: "QR code for your authenticator app" }),
    ).toBeVisible();
    totpSecret = (await authenticator.locator("code").first().textContent())!.replace(/\s/g, "");
    await authenticator.getByLabel("Code from the app").fill(totpCode(totpSecret));
    await authenticator.getByRole("button", { name: "Confirm" }).click();
    await expect(
        member.getByRole("status").filter({ hasText: "Your authenticator app is set up." }),
    ).toBeVisible();

    const password = member.getByRole("region", { name: "Password", exact: true });
    await password.getByLabel("New password", { exact: true }).fill(PASSWORD);
    await password.getByLabel("Repeat the new password").fill(PASSWORD);
    await password.getByRole("button", { name: "Add password" }).click();
    await expect(
        member.getByRole("status").filter({ hasText: "Your password was saved." }),
    ).toBeVisible();

    // The header shows the new member's initials.
    await expect(accountLink(member, "Noah Example")).toContainText("NE");
    await member.context().close();
});

test("a password sign-in always asks for the authenticator code", async ({ browser }) => {
    const member = await memberPage(browser);
    await member.goto("/sign-in");
    const form = member.getByRole("region", { name: "Sign in with a password" });
    await form.getByLabel("Your email address").fill(MEMBER);
    await form.getByLabel("Password", { exact: true }).fill("not the password at all");
    await form.getByRole("button", { name: "Sign in" }).click();
    await expect(form.getByRole("alert")).toBeVisible();
    await expect(form.getByLabel("Authentication code")).toHaveCount(0);

    await form.getByLabel("Password", { exact: true }).fill(PASSWORD);
    await form.getByRole("button", { name: "Sign in" }).click();
    await expect(form.getByLabel("Authentication code")).toBeVisible();
    // No session yet.
    expect((await member.request.get("/api/me")).status()).toBe(401);

    await form.getByLabel("Authentication code").fill(totpCode(totpSecret));
    await form.getByRole("button", { name: "Verify code" }).click();
    await expect(member.getByRole("heading", { name: /^Get pkg/, level: 1 })).toBeVisible();
    await member.context().close();
});

test("a member signs in with an emailed link and lands where they were going", async ({
    browser,
    harness,
    baseURL,
}) => {
    const member = await memberPage(browser);
    await member.goto("/settings/installations");
    await expect(member).toHaveURL("/sign-in?redirect=%2Fsettings%2Finstallations");
    const before = await mailCount(harness, MEMBER);
    const form = member.getByRole("region", { name: "Email me a sign-in link" });
    await form.getByLabel("Email address").fill(MEMBER);
    await form.getByRole("button", { name: "Email me a link" }).click();
    await expect(form.getByRole("status")).toContainText("a sign-in link is on its way");
    // Reloading the confirmation sends no second link, which would stop the first from working.
    await member.reload();
    await expect(form.getByRole("status")).toHaveCount(0);

    const message = await waitForMail(harness, MEMBER, before);
    expect(await mailCount(harness, MEMBER)).toBe(before + 1);
    await member.goto(linkIn(message, baseURL!));
    await expect(member).toHaveURL("/settings/installations");
    await expect(member.getByRole("heading", { name: "Installations", level: 1 })).toBeVisible();
    await member.context().close();
});

test("a member resets a forgotten password from an emailed link", async ({
    page,
    browser,
    harness,
    baseURL,
}) => {
    const member = await memberPage(browser);
    await member.goto("/sign-in");
    await member.getByRole("link", { name: "Forgot your password?" }).click();
    const form = member.getByRole("region", { name: "Reset your password" });
    const before = await mailCount(harness, MEMBER);
    await form.getByLabel("Your email address").fill(MEMBER);
    await form.getByRole("button", { name: "Email me a reset link" }).click();
    await expect(form.getByRole("status")).toContainText("a reset link is on its way");
    await member.reload();
    await expect(form.getByRole("status")).toHaveCount(0);

    const message = await waitForMail(harness, MEMBER, before);
    expect(await mailCount(harness, MEMBER)).toBe(before + 1);
    await member.goto(linkIn(message, baseURL!));
    await member.getByLabel("New password", { exact: true }).fill(PASSWORD);
    await member.getByLabel("Repeat the new password").fill(PASSWORD);
    await member.getByRole("button", { name: "Change password" }).click();

    // The sign-in page reports the change once; reloading it posts the used link again nowhere.
    const changed = member.getByRole("status").filter({ hasText: "Password changed" });
    await expect(member).toHaveURL("/sign-in");
    await expect(changed).toBeVisible();
    await member.reload();
    await expect(changed).toHaveCount(0);
    await expect(member.getByRole("alert")).toHaveCount(0);

    await signInWithPassword(member);

    // A link opened where another member is signed in still says the password changed, and
    // that member stays signed in.
    const again = await mailCount(harness, MEMBER);
    await member.context().clearCookies();
    await member.goto("/sign-in?step=forgot");
    await form.getByLabel("Your email address").fill(MEMBER);
    await form.getByRole("button", { name: "Email me a reset link" }).click();
    await expect(form.getByRole("status")).toContainText("a reset link is on its way");
    await page.goto(linkIn(await waitForMail(harness, MEMBER, again), baseURL!));
    await page.getByLabel("New password", { exact: true }).fill(PASSWORD);
    await page.getByLabel("Repeat the new password").fill(PASSWORD);
    await page.getByRole("button", { name: "Change password" }).click();
    await expect(page).toHaveURL("/sign-in");
    await expect(page.getByRole("status").filter({ hasText: "Password changed" })).toBeVisible();
    await page.goto("/sign-in");
    await expect(page).toHaveURL("/");
    await member.context().close();
});

test("roles change, the last administrator stays, and removal ends the member's sessions", async ({
    page,
    browser,
}) => {
    await page.goto("/settings/members");
    const self = page.getByRole("listitem").filter({ hasText: ADMIN_EMAIL });
    await self.getByRole("button", { name: "Remove" }).click();
    await page.getByRole("dialog").getByRole("button", { name: "Remove" }).click();
    await expect(self.getByRole("alert")).toHaveText(
        "This is the server’s last administrator. Make someone else an administrator first.",
    );

    const row = page.getByRole("listitem").filter({ hasText: MEMBER });
    await expect(row).toContainText("Active");
    await row.getByRole("button", { name: "Make administrator" }).click();
    await expect(
        page.getByRole("status").filter({ hasText: "The role was changed." }),
    ).toBeVisible();
    await expect(row.getByText("Administrator", { exact: true })).toBeVisible();
    await row.getByRole("button", { name: "Make member" }).click();
    await expect(row.getByText("Member", { exact: true })).toBeVisible();

    // A signed-in member is signed out by removal.
    const member = await memberPage(browser);
    await signInWithPassword(member);

    await row.getByRole("button", { name: "Remove" }).click();
    const dialog = page.getByRole("dialog");
    await expect(dialog).toContainText("The account is disabled");
    await dialog.getByRole("button", { name: "Remove" }).click();
    await expect(row).toContainText("Disabled");

    await member.reload();
    await expect(member).toHaveURL(/\/sign-in\?redirect=/);
    await member.context().close();
});

test("an administrator chooses an address's groups when adding it, and changes them later", async ({
    page,
    request,
}) => {
    const grouped = "jo@example.test";
    const family = await createGroup(request, "Family");
    const friends = await createGroup(request, "Close Friends");

    await page.goto("/settings/members");
    const form = page.getByRole("form", { name: "Add an address" });
    await form.getByLabel("Email address").fill(grouped);
    await form.getByRole("checkbox", { name: "Family", exact: true }).check();
    await form.getByText("Give me a link to copy").click();
    await form.getByRole("button", { name: "Add" }).click();

    // The groups apply before the person joins. Only what the row shows counts, not its closed
    // dialogs.
    const row = page.getByRole("listitem").filter({ hasText: grouped });
    const shown = { useInnerText: true };
    await expect(row).toContainText("Invited");
    await expect(row).toContainText("Family", shown);
    await expect(row).not.toContainText("Close Friends", shown);
    expect(await groupAddresses(request, family)).toEqual([grouped]);

    await row.getByRole("button", { name: "Change groups" }).click();
    const dialog = page.getByRole("dialog", { name: `Groups for ${grouped}` });
    await expect(dialog.getByRole("checkbox", { name: "Family", exact: true })).toBeChecked();
    await dialog.getByRole("checkbox", { name: "Family", exact: true }).uncheck();
    await dialog.getByRole("checkbox", { name: "Close Friends", exact: true }).check();
    await dialog.getByRole("button", { name: "Save groups" }).click();

    await expect(
        page.getByRole("status").filter({ hasText: "The address’s groups were changed." }),
    ).toBeVisible();
    await expect(row).toContainText("Close Friends", shown);
    await expect(row).not.toContainText("Family", shown);
    expect(await groupAddresses(request, family)).toEqual([]);
    expect(await groupAddresses(request, friends)).toEqual([grouped]);

    // Removal says the address leaves its groups.
    await row.getByRole("button", { name: "Remove" }).click();
    const confirm = page.getByRole("dialog", { name: `Remove ${grouped}?` });
    await expect(confirm).toContainText("Close Friends");
    await confirm.getByRole("button", { name: "Remove" }).click();
    await expect(
        page.getByRole("status").filter({ hasText: "The address was removed." }),
    ).toBeVisible();
    expect(await groupAddresses(request, friends)).toEqual([]);
});
