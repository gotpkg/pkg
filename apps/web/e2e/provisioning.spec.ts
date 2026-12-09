import { adminApi } from "./support/clients";
import { newUdid } from "./support/devices";
import { expect, test } from "./support/fixtures";
import { invitationLink, join } from "./support/members";
import { ADMIN_EMAIL } from "./support/servers";

// Every member's devices for administrators (README "Administration"). These servers have no App
// Store Connect key, so every device's registration is manual.

const MEMBER = { email: "rory@example.test", name: "Rory Recorded" };

test.use({
    storageState: async ({}, use, testInfo) => use(testInfo.project.metadata.adminState as string),
});

test("an administrator records a member's device by UDID, and Provisioning lists it for the operator to register", async ({
    page,
    browser,
    baseURL,
}, testInfo) => {
    const admin = await adminApi(baseURL!, testInfo);
    const link = await invitationLink(admin, MEMBER.email);
    await admin.dispose();
    const member = await (await browser.newContext({ storageState: undefined })).newPage();
    await join(member, link, MEMBER.name);

    await page.goto("/settings/provisioning");
    const settings = page.getByRole("navigation", { name: "Settings" });
    await expect(settings.getByRole("link", { name: "Provisioning" })).toHaveAttribute(
        "aria-current",
        "page",
    );
    const form = page.getByRole("form", { name: "Record a device" });
    const udid = newUdid();

    // Refusals name what to change, next to the field.
    await form.getByLabel("Member’s email address").fill("nobody@example.test");
    await form.getByLabel("UDID").fill(udid);
    await form.getByLabel("Name", { exact: true }).fill("Rory’s old iPhone");
    await form.getByRole("button", { name: "Record device" }).click();
    await expect(
        form.getByText("No member has this address. Add it under Members first."),
    ).toBeVisible();

    await form.getByLabel("Member’s email address").fill(MEMBER.email);
    await form.getByLabel("UDID").fill("not-a-udid-but-long-enough-0000");
    await form.getByRole("button", { name: "Record device" }).click();
    await expect(form.getByText(/^Enter the UDID as 40 hexadecimal digits/)).toBeVisible();

    await form.getByLabel("UDID").fill(udid);
    await form.getByLabel("Model").fill("iPhone12,8");
    await form.getByRole("button", { name: "Record device" }).click();
    await expect(
        page.getByRole("status").filter({ hasText: "The device was recorded." }),
    ).toBeVisible();

    const device = page
        .getByRole("list", { name: "Devices", exact: true })
        .getByRole("listitem")
        .filter({ hasText: udid });
    await expect(device).toContainText("Rory’s old iPhone");
    await expect(device).toContainText(MEMBER.name);
    await expect(device).toContainText(MEMBER.email);
    await expect(device).toContainText("iPhone12,8");
    await expect(device).toContainText("Manual registration");
    await expect(device).toContainText(
        "This server has no App Store Connect key, so register this device in your Apple developer account",
    );
    await expect(device.getByRole("button", { name: "Retry registration" })).toHaveCount(0);

    // A device enrolled to one member is never recorded for another.
    await form.getByLabel("Member’s email address").fill(ADMIN_EMAIL);
    await form.getByLabel("UDID").fill(udid);
    await form.getByLabel("Name", { exact: true }).fill("Not Ada’s");
    await form.getByRole("button", { name: "Record device" }).click();
    await expect(
        form.getByText("This device is enrolled to another member, who has to remove it first."),
    ).toBeVisible();

    // The member sees it among their devices, and none of the administration.
    await member.goto("/settings/devices");
    await expect(member.getByRole("list", { name: "Your devices" })).toContainText(
        "Rory’s old iPhone",
    );
    await expect(
        member
            .getByRole("navigation", { name: "Settings" })
            .getByRole("link", { name: "Provisioning" }),
    ).toHaveCount(0);
    for (const path of ["/settings/provisioning", "/settings/webhooks"]) {
        const response = await member.goto(path);
        expect(response?.status(), path).toBe(404);
        await expect(member.getByRole("heading", { name: "This page isn’t here" })).toBeVisible();
    }
    await member.context().close();
});
