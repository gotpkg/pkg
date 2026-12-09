import { createHash } from "node:crypto";

import type { CDPSession, Page } from "@playwright/test";

import { adminApi } from "./support/clients";
import { expect, photo, test } from "./support/fixtures";
import { accountLink, invitationLink, join } from "./support/members";
import { totpCode } from "./support/totp";

// A member's own account settings: name, photo and every way of signing in (README "Profile" and
// "Sign-in methods"). It runs as its own member: adding a password signs out the member's other
// sessions, which must never be the administrator's that other files share.

test.describe.configure({ mode: "serial" });

const EMAIL = "pat@example.test";
const PASSWORD = "pat's long enough password";
let page: Page;
let cdp: CDPSession;

async function addAuthenticator(transport: "internal" | "usb"): Promise<string> {
    const { authenticatorId } = await cdp.send("WebAuthn.addVirtualAuthenticator", {
        options: {
            protocol: "ctap2",
            transport,
            hasResidentKey: true,
            hasUserVerification: true,
            isUserVerified: true,
            automaticPresenceSimulation: true,
        },
    });
    return authenticatorId;
}

test.beforeAll(async ({ browser, baseURL }, testInfo) => {
    const admin = await adminApi(baseURL!, testInfo);
    const link = await invitationLink(admin, EMAIL);
    await admin.dispose();
    page = await (await browser.newContext()).newPage();
    cdp = await page.context().newCDPSession(page);
    await cdp.send("WebAuthn.enable");
    await join(page, link, "Pat Example");
});

test.afterAll(async () => {
    await page.context().close();
});

async function imageDigest(src: string): Promise<string> {
    const response = await page.request.get(src);
    expect(response.status()).toBe(200);
    return createHash("sha256")
        .update(await response.body())
        .digest("hex");
}

test("the header's photo or initials open the account settings", async () => {
    await page.goto("/");
    await expect(accountLink(page, "Pat Example")).toContainText("PE");
    await accountLink(page, "Pat Example").click();

    await expect(page).toHaveURL("/settings");
    await expect(page.getByRole("heading", { name: "Profile", level: 1 })).toBeVisible();
    const settings = page.getByRole("navigation", { name: "Settings" });
    await expect(settings.getByRole("link", { name: "Profile" })).toHaveAttribute(
        "aria-current",
        "page",
    );
    // A member who is not an administrator sees no administration, and its pages are not found,
    // like a path no page has.
    await expect(settings.getByRole("heading", { name: "Administration" })).toHaveCount(0);
    for (const path of [
        "/settings/members",
        "/settings/apps",
        "/settings/automation",
        "/get-pkg",
    ]) {
        const response = await page.goto(path);
        expect(response?.status(), path).toBe(404);
        await expect(page.getByRole("heading", { name: "This page isn’t here" })).toBeVisible();
    }
});

test("a member renames themselves, and the header and the member list show the new name", async ({
    baseURL,
}, testInfo) => {
    await page.goto("/settings");
    await expect(page.getByText(EMAIL)).toBeVisible();

    await page.getByRole("textbox", { name: "Name", exact: true }).fill("Pat Renamed");
    await page.getByRole("button", { name: "Save name" }).click();
    await expect(
        page.getByRole("status").filter({ hasText: "Your name was saved." }),
    ).toBeVisible();
    await expect(accountLink(page, "Pat Renamed")).toContainText("PR");

    const admin = await (
        await page
            .context()
            .browser()!
            .newContext({
                baseURL,
                storageState: testInfo.project.metadata.adminState as string,
            })
    ).newPage();
    await admin.goto("/settings/members");
    await expect(admin.getByRole("listitem").filter({ hasText: EMAIL })).toContainText(
        "Pat Renamed",
    );
    await admin.context().close();
});

test("a name typed before the page's scripts load is the name saved", async () => {
    // Scripts that never arrive: the page works as the server rendered it.
    await page.route("**/*.js", route =>
        route.fulfill({ contentType: "text/javascript", body: "" }),
    );
    await page.goto("/settings");
    await page.getByRole("textbox", { name: "Name", exact: true }).fill("Pat Without Scripts");
    await page.getByRole("button", { name: "Save name" }).click();
    await expect(
        page.getByRole("status").filter({ hasText: "Your name was saved." }),
    ).toBeVisible();
    await expect(accountLink(page, "Pat Without Scripts")).toBeVisible();
    await page.unroute("**/*.js");

    await page.getByRole("textbox", { name: "Name", exact: true }).fill("Pat Renamed");
    await page.getByRole("button", { name: "Save name" }).click();
    await expect(accountLink(page, "Pat Renamed")).toBeVisible();
});

test("a member adds a photo, replaces it, and removes it to show their initials again", async () => {
    await page.goto("/settings");
    await expect(page.getByRole("button", { name: "Add a photo" })).toBeEnabled();
    await page.locator('input[type="file"]').setInputFiles({
        name: "first.png",
        mimeType: "image/png",
        buffer: await photo(page),
    });
    await page.getByRole("button", { name: "Use photo" }).click();
    await expect(
        page.getByRole("status").filter({ hasText: "Your photo was saved." }),
    ).toBeVisible();
    const avatar = accountLink(page, "Pat Renamed").locator("img");
    await expect(avatar).toHaveAttribute("src", /\/api\/members\/.+\/image/);
    const firstSrc = (await avatar.getAttribute("src"))!;
    const first = await imageDigest(firstSrc);

    await expect(page.getByRole("button", { name: "Choose a new photo" })).toBeEnabled();
    await page.locator('input[type="file"]').setInputFiles({
        name: "second.png",
        mimeType: "image/png",
        buffer: await photo(page, "#2b8a3e"),
    });
    await page.getByRole("button", { name: "Use photo" }).click();
    await expect(
        page.getByRole("status").filter({ hasText: "Your photo was saved." }),
    ).toBeVisible();
    // Each stored photo has its own URL, so a replaced one is never served from a cache.
    await expect(avatar).not.toHaveAttribute("src", firstSrc);
    const src = (await avatar.getAttribute("src"))!;
    expect(await imageDigest(src)).not.toBe(first);

    await page.getByRole("button", { name: "Remove photo" }).click();
    await expect(
        page.getByRole("status").filter({ hasText: "Your photo was removed." }),
    ).toBeVisible();
    await expect(accountLink(page, "Pat Renamed")).toContainText("PR");
    expect((await page.request.get(src)).status()).toBe(404);
});

test("a member adds passkeys from two devices and removes them; sign-in links remain", async () => {
    await page.goto("/settings/sign-in");
    const passkeys = page.getByRole("region", { name: "Passkeys", exact: true });
    await expect(passkeys.getByText("No passkeys yet.")).toBeVisible();

    const phone = await addAuthenticator("internal");
    await passkeys.getByRole("button", { name: "Create a passkey" }).click();
    await expect(passkeys.getByRole("listitem")).toHaveCount(1);
    await expect(passkeys.getByRole("listitem")).not.toContainText("No passkeys yet.");

    // A second device: Chrome allows one platform authenticator per page.
    await cdp.send("WebAuthn.removeVirtualAuthenticator", { authenticatorId: phone });
    await addAuthenticator("usb");
    await passkeys.getByRole("button", { name: "Create a passkey" }).click();
    await expect(passkeys.getByRole("listitem")).toHaveCount(2);

    await passkeys.getByRole("listitem").first().getByRole("button", { name: "Remove" }).click();
    await page.getByRole("dialog").getByRole("button", { name: "Remove passkey" }).click();
    await expect(
        page.getByRole("status").filter({ hasText: "The passkey was removed." }),
    ).toBeVisible();
    await expect(passkeys.getByRole("listitem")).toHaveCount(1);

    // README: a sign-in link always remains, so even the last passkey can go.
    await passkeys.getByRole("button", { name: "Remove", exact: true }).click();
    await page.getByRole("dialog").getByRole("button", { name: "Remove passkey" }).click();
    await expect(passkeys.getByText("No passkeys yet.")).toBeVisible();
});

/** Tries the password on a fresh browser's sign-in page; true when the server asks for the code. */
async function passwordAsksForCode(fresh: Page): Promise<boolean> {
    await fresh.goto("/sign-in");
    const form = fresh.getByRole("region", { name: "Sign in with a password" });
    await form.getByLabel("Your email address").fill(EMAIL);
    await form.getByLabel("Password", { exact: true }).fill(PASSWORD);
    await form.getByRole("button", { name: "Sign in" }).click();
    const code = form.getByLabel("Authentication code");
    const refused = form.getByRole("alert");
    await expect(code.or(refused)).toBeVisible();
    return code.isVisible();
}

async function setUpAuthenticator(authenticator: ReturnType<Page["getByRole"]>): Promise<void> {
    const secret = (await authenticator
        .getByText(/Setup key:/)
        .locator("code")
        .textContent())!;
    await authenticator.getByLabel("Code from the app").fill(totpCode(secret.replace(/\s/g, "")));
    await authenticator.getByRole("button", { name: "Confirm" }).click();
}

test("a password comes only after an authenticator app, and removing the app turns it off", async ({
    browser,
}) => {
    await page.goto("/settings/sign-in");
    const password = page.getByRole("region", { name: "Password", exact: true });
    await expect(password).toContainText("Set up an authenticator app first.");
    await expect(password.getByLabel("New password", { exact: true })).toHaveCount(0);

    const authenticator = page.getByRole("region", { name: "Authenticator app" });
    await authenticator.getByRole("button", { name: "Set up an authenticator app" }).click();
    await expect(
        authenticator.getByRole("img", { name: "QR code for your authenticator app" }),
    ).toBeVisible();
    await setUpAuthenticator(authenticator);
    await expect(
        page.getByRole("status").filter({ hasText: "Your authenticator app is set up." }),
    ).toBeVisible();

    await password.getByLabel("New password", { exact: true }).fill(PASSWORD);
    await password.getByLabel("Repeat the new password").fill(PASSWORD);
    await password.getByRole("button", { name: "Add password" }).click();
    await expect(
        page.getByRole("status").filter({ hasText: "Your other sessions were signed out." }),
    ).toBeVisible();

    const fresh = await (await browser.newContext()).newPage();
    expect(await passwordAsksForCode(fresh)).toBe(true);

    // With a password, removing the app asks for it.
    await authenticator.getByRole("button", { name: "Remove" }).click();
    const dialog = page.getByRole("dialog");
    await dialog.getByLabel("Your password").fill(PASSWORD);
    await dialog.getByRole("button", { name: "Remove authenticator app" }).click();
    await expect(password).toContainText(
        "Password sign-in is off until you set up an authenticator app.",
    );

    await fresh.context().clearCookies();
    expect(await passwordAsksForCode(fresh)).toBe(false);
    await fresh.context().close();

    // A new authenticator, confirmed with the password, turns password sign-in back on.
    await authenticator.getByLabel("Your password").fill(PASSWORD);
    await authenticator.getByRole("button", { name: "Set up an authenticator app" }).click();
    await setUpAuthenticator(authenticator);
    await expect(password.getByLabel("Current password")).toBeVisible();
    await expect(authenticator).toContainText("Password sign-in asks for its code every time.");
});

test("signing out from the settings ends the session", async () => {
    await page.goto("/settings");
    await page
        .getByRole("navigation", { name: "Settings" })
        .getByRole("button", { name: "Sign out" })
        .click();
    await expect(page).toHaveURL("/sign-in");
    expect((await page.request.get("/api/me")).status()).toBe(401);
});
