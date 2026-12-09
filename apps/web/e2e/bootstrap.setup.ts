import { expect, photo, test, withVirtualAuthenticator } from "./support/fixtures";
import { linkIn, mailCount, waitForMail } from "./support/mail";
import { accountLink } from "./support/members";
import { ADMIN_EMAIL, adminStatePath } from "./support/servers";

// A fresh server has no account. The operator's PKG_SERVER_ADMIN_EMAIL becomes the first
// administrator only by proving the mailbox: a sign-in link request sends it an invitation, and
// joining through it creates the account. The administrator's browser state is saved for the other
// files.

test("the operator joins a fresh server through a sign-in link, with a name, a photo and a passkey", async ({
    page,
    harness,
    baseURL,
}) => {
    await withVirtualAuthenticator(page);

    // Nothing but the sign-in page before signing in.
    await page.goto("/");
    await expect(page).toHaveURL("/sign-in?redirect=%2F");
    await expect(page.getByRole("heading", { name: "Sign in", exact: true })).toBeVisible();

    // An address that is not on the list gets the same answer, and no email.
    const stranger = "stranger@example.test";
    const linkForm = page.getByRole("region", { name: "Email me a sign-in link" });
    await linkForm.getByLabel("Email address").fill(stranger);
    await linkForm.getByRole("button", { name: "Email me a link" }).click();
    await expect(page.getByRole("status")).toHaveText(
        `If ${stranger} is on this server’s list, a sign-in link is on its way. It works once, for 10 minutes.`,
    );

    await linkForm.getByLabel("Email address").fill(ADMIN_EMAIL);
    await linkForm.getByRole("button", { name: "Email me a link" }).click();
    await expect(page.getByRole("status")).toHaveText(
        `If ${ADMIN_EMAIL} is on this server’s list, a sign-in link is on its way. It works once, for 10 minutes.`,
    );
    const invitation = await waitForMail(harness, ADMIN_EMAIL, 0);
    expect(await mailCount(harness, stranger)).toBe(0);

    const joinLink = linkIn(invitation, baseURL!);
    expect(new URL(joinLink).pathname).toBe("/join");
    expect(new URL(joinLink).hash).toMatch(/^#token=./);
    await page.goto(joinLink);
    await expect(
        page.getByRole("heading", { name: `Join the pkg server at ${new URL(baseURL!).host}` }),
    ).toBeVisible();
    await expect(page.getByText(`You were invited as ${ADMIN_EMAIL}.`)).toBeVisible();
    await expect(page.getByText(/Joining doesn’t register a device/)).toBeVisible();

    await page.getByLabel("Your name").fill("Ada Admin");
    await expect(page.getByRole("button", { name: "Choose a photo" })).toBeEnabled();
    await page.locator('input[type="file"]').setInputFiles({
        name: "ada.png",
        mimeType: "image/png",
        buffer: await photo(page),
    });
    await expect(page.getByRole("heading", { name: "Crop your photo" })).toBeVisible();
    await page.getByRole("slider", { name: "Zoom" }).press("ArrowRight");
    await page.getByRole("button", { name: "Use photo" }).click();
    await expect(
        page.getByRole("img", { name: "You, as other members will see you" }),
    ).toBeVisible();
    await page.getByRole("button", { name: "Join" }).click();

    await expect(
        page.getByRole("heading", { name: "You’re in. How will you sign in next time?" }),
    ).toBeVisible();
    await expect(page).toHaveURL("/join");
    await page.getByRole("button", { name: "Create a passkey" }).click();
    await expect(page.getByText("Your passkey is ready.")).toBeVisible();
    await page.getByRole("link", { name: "Continue" }).click();
    await expect(page.getByRole("heading", { name: /^Get pkg/, level: 1 })).toBeVisible();

    // The photo, cropped to a square JPEG no larger than 1024 pixels, is the member's image.
    const avatar = accountLink(page, "Ada Admin").locator("img");
    await expect(avatar).toHaveAttribute("src", /\/api\/members\/.+\/image/);
    const image = await page.request.get((await avatar.getAttribute("src"))!);
    expect(image.headers()["content-type"]).toBe("image/jpeg");

    // The account settings list the server's administration for an administrator.
    await accountLink(page, "Ada Admin").click();
    const settings = page.getByRole("navigation", { name: "Settings" });
    await expect(settings.getByRole("heading", { name: "Administration" })).toBeVisible();

    // Signing out and back in with the passkey.
    await settings.getByRole("button", { name: "Sign out" }).click();
    await expect(page).toHaveURL("/sign-in");
    await page.getByRole("button", { name: "Sign in with a passkey" }).click();
    await expect(page.getByRole("heading", { name: /^Get pkg/, level: 1 })).toBeVisible();

    await page.context().storageState({ path: adminStatePath(harness) });
});
