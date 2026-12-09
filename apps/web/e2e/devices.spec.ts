import { adminApi } from "./support/clients";
import { IOS_27_SAFARI, newUdid, respondAsDevice, startEnrollment } from "./support/devices";
import { expect, test } from "./support/fixtures";
import { invitationLink, join } from "./support/members";

// A member's own devices in the account settings (README "Devices"): enrolling another, renaming
// and removing. It runs as a member of its own, on an iPhone.

test.use({ userAgent: IOS_27_SAFARI });

test("a member enrolls a device from Devices, renames it, and removes it after confirming", async ({
    page,
    baseURL,
}, testInfo) => {
    const admin = await adminApi(baseURL!, testInfo);
    const link = await invitationLink(admin, "devi@example.test");
    await admin.dispose();
    await join(page, link, "Devi Devices");

    await page.goto("/settings/devices");
    const settings = page.getByRole("navigation", { name: "Settings" });
    await expect(settings.getByRole("link", { name: "Devices" })).toHaveAttribute(
        "aria-current",
        "page",
    );
    const devices = page.getByRole("list", { name: "Your devices" });
    await expect(devices).toContainText("No enrolled devices.");
    await expect(
        page.getByText("Each member can enroll up to 5 devices on this server."),
    ).toBeVisible();

    const challenge = await startEnrollment(page, "Enroll this iPhone");
    await expect(page).toHaveURL("/settings/devices");
    await expect(page.getByRole("status").filter({ hasText: "Enrollment started" })).toBeVisible();
    const back = await respondAsDevice(baseURL!, {
        udid: newUdid(),
        challenge,
        product: "iPhone17,1",
        deviceName: "Devi’s iPhone",
    });
    expect(back).toBe("/settings/devices?enrollment=received");
    await page.goto(back);
    await expect(
        page.getByRole("status").filter({ hasText: "Your device was received." }),
    ).toBeVisible();
    const device = devices.getByRole("listitem").filter({ hasText: "Devi’s iPhone" });
    await expect(device).toContainText("iPhone17,1");
    await expect(device).toContainText("Enrolled");
    await expect(device).toContainText("Waiting for the operator");

    await device.getByRole("button", { name: "Rename" }).click();
    const rename = page.getByRole("dialog", { name: "Rename Devi’s iPhone" });
    await rename.getByLabel("Name").fill("  Work iPhone ");
    await rename.getByRole("button", { name: "Save" }).click();
    await expect(
        page.getByRole("status").filter({ hasText: "The device was renamed." }),
    ).toBeVisible();
    const renamed = devices.getByRole("listitem").filter({ hasText: "Work iPhone" });
    await expect(renamed).toContainText("iPhone17,1");

    await renamed.getByRole("button", { name: "Remove" }).click();
    const confirm = page.getByRole("dialog", { name: "Remove Work iPhone?" });
    await expect(confirm).toContainText(
        "It stays registered with the operator’s Apple developer account, and keeps installing builds that already include it until their profiles expire.",
    );
    await expect(confirm).toContainText("Builds the server prepares from now on leave it out.");
    await confirm.getByRole("button", { name: "Cancel" }).click();
    await expect(renamed).toBeVisible();

    await renamed.getByRole("button", { name: "Remove" }).click();
    await confirm.getByRole("button", { name: "Remove" }).click();
    await expect(
        page.getByRole("status").filter({ hasText: "The device was removed." }),
    ).toBeVisible();
    await expect(devices).toContainText("No enrolled devices.");
});
