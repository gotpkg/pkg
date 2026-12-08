import { createHash } from "node:crypto";

import type { CDPSession, Page } from "@playwright/test";

import { adminApi } from "./support/clients";
import { expect, photo, test } from "./support/fixtures";
import { invitationLink, join } from "./support/members";
import { totpCode } from "./support/totp";

// A member's own profile: name, photo and every way of signing in (README "Profile" and
// "Credentials"). It runs as its own member: adding a password signs out the member's other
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

const header = () => page.getByRole("navigation", { name: "Main" });

async function imageDigest(src: string): Promise<string> {
    const response = await page.request.get(src);
    expect(response.status()).toBe(200);
    return createHash("sha256")
        .update(await response.body())
        .digest("hex");
}

test("a member renames themselves, and the header and the member list show the new name", async ({
    baseURL,
}, testInfo) => {
    await page.goto("/profile");
    await expect(page.getByText(EMAIL)).toBeVisible();
    await expect(header().getByRole("img", { name: "Pat Example" })).toHaveText("PE");

    await page.getByLabel("Name", { exact: true }).fill("Pat Renamed");
    await page.getByRole("button", { name: "Save name" }).click();
    await expect(
        page.getByRole("status").filter({ hasText: "Your name was saved." }),
    ).toBeVisible();
    await expect(header().getByRole("img", { name: "Pat Renamed" })).toHaveText("PR");

    const admin = await (
        await page
            .context()
            .browser()!
            .newContext({
                baseURL,
                storageState: testInfo.project.metadata.adminState as string,
            })
    ).newPage();
    await admin.goto("/admin/members");
    await expect(admin.getByRole("listitem").filter({ hasText: EMAIL })).toContainText(
        "Pat Renamed",
    );
    await admin.context().close();
});

test("a member adds a photo, replaces it, and removes it to show their initials again", async () => {
    await page.goto("/profile");
    await page.locator('input[type="file"]').setInputFiles({
        name: "first.png",
        mimeType: "image/png",
        buffer: await photo(page),
    });
    await page.getByRole("button", { name: "Use photo" }).click();
    await expect(
        page.getByRole("status").filter({ hasText: "Your photo was saved." }),
    ).toBeVisible();
    const avatar = header().getByRole("img", { name: "Pat Renamed" });
    await expect(avatar).toHaveAttribute("src", /\/api\/members\/.+\/image/);
    const firstSrc = (await avatar.getAttribute("src"))!;
    const first = await imageDigest(firstSrc);

    await page.locator('input[type="file"]').setInputFiles({
        name: "second.png",
        mimeType: "image/png",
        buffer: await photo(page, "#2b8a3e"),
    });
    await page.getByRole("button", { name: "Use photo" }).click();
    // Each stored photo has its own URL, so a replaced one is never served from a cache.
    await expect(avatar).not.toHaveAttribute("src", firstSrc);
    const src = (await avatar.getAttribute("src"))!;
    expect(await imageDigest(src)).not.toBe(first);

    await page.getByRole("button", { name: "Remove photo" }).click();
    await expect(
        page.getByRole("status").filter({ hasText: "Your photo was removed." }),
    ).toBeVisible();
    await expect(avatar).toHaveText("PR");
    expect((await page.request.get(src)).status()).toBe(404);
});

test("a member adds passkeys from two devices and removes them; sign-in links remain", async () => {
    await page.goto("/profile");
    const passkeys = page.getByRole("region", { name: "Passkeys", exact: true });
    await expect(passkeys.getByText("No passkeys.")).toBeVisible();

    const phone = await addAuthenticator("internal");
    await passkeys.getByRole("button", { name: "Add a passkey" }).click();
    await expect(passkeys.getByRole("listitem")).toHaveCount(1);

    // A second device: Chrome allows one platform authenticator per page.
    await cdp.send("WebAuthn.removeVirtualAuthenticator", { authenticatorId: phone });
    await addAuthenticator("usb");
    await passkeys.getByRole("button", { name: "Add a passkey" }).click();
    await expect(passkeys.getByRole("listitem")).toHaveCount(2);

    await passkeys.getByRole("listitem").first().getByRole("button", { name: "Remove" }).click();
    await page.getByRole("alertdialog").getByRole("button", { name: "Remove passkey" }).click();
    await expect(passkeys.getByRole("listitem")).toHaveCount(1);

    // README: a sign-in link always remains, so even the last passkey can go.
    await passkeys.getByRole("button", { name: "Remove", exact: true }).click();
    await page.getByRole("alertdialog").getByRole("button", { name: "Remove passkey" }).click();
    await expect(passkeys.getByText("No passkeys.")).toBeVisible();
});

/** Tries the password on a fresh browser's sign-in page; true when the store asks for the code. */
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

test("a password comes only after an authenticator app, and removing the app turns it off", async ({
    browser,
}) => {
    await page.goto("/profile");
    const password = page.getByRole("region", { name: "Password", exact: true });
    await expect(password).toContainText("Set up an authenticator app first.");
    await expect(password.getByLabel("New password", { exact: true })).toHaveCount(0);

    const authenticator = page.getByRole("region", { name: "Authenticator app" });
    await authenticator.getByRole("button", { name: "Set up an authenticator app" }).click();
    const secret = (await authenticator
        .getByText(/^Setup key:/)
        .locator("code")
        .textContent())!;
    await authenticator.getByLabel("Code from the app").fill(totpCode(secret.replace(/\s/g, "")));
    await authenticator.getByRole("button", { name: "Confirm" }).click();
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
    await authenticator.getByRole("button", { name: "Remove authenticator app" }).click();
    const dialog = page.getByRole("alertdialog");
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
    const again = (await authenticator
        .getByText(/^Setup key:/)
        .locator("code")
        .textContent())!;
    await authenticator.getByLabel("Code from the app").fill(totpCode(again.replace(/\s/g, "")));
    await authenticator.getByRole("button", { name: "Confirm" }).click();
    await expect(password.getByLabel("Current password")).toBeVisible();
    await expect(authenticator).toContainText("Password sign-in asks for its code every time.");
});
