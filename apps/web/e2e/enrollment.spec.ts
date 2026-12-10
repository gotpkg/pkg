import type { Page } from "@playwright/test";

import {
    IOS_26_SAFARI,
    IOS_27_SAFARI,
    MAC_SAFARI,
    newUdid,
    respondAsDevice,
    startEnrollment,
} from "./support/devices";
import { expect, test } from "./support/fixtures";
import { joinAsNewMember } from "./support/members";

// Enrolling a device on the home page before pkg (README "Enrolling a device"). Each test joins as
// a member of its own, so no other file's choices change what it is offered. These servers have no
// App Store Connect key, so a received device waits for the operator to register it.

function installStep(page: Page) {
    return page
        .getByRole("listitem")
        .filter({ has: page.getByRole("heading", { name: "Install pkg" }) });
}

test.describe("on an iPhone with iOS 27", () => {
    test.use({ userAgent: IOS_27_SAFARI });

    test("a member enrolls this iPhone, and the page says it was received and what happens next", async ({
        page,
        baseURL,
    }, testInfo) => {
        await joinAsNewMember(page, baseURL!, testInfo, "iris@example.test", "Iris Enrolls");
        await expect(page.getByRole("heading", { name: "Enroll your iPhone" })).toBeVisible();
        await expect(page.getByRole("button", { name: "Install pkg" })).toHaveCount(0);

        const challenge = await startEnrollment(page, "Enroll this iPhone");
        await expect(page).toHaveURL("/");
        await expect(
            page.getByRole("status").filter({ hasText: "Enrollment started" }),
        ).toBeVisible();
        await expect(
            page.getByText("Open Settings, tap Profile Downloaded, then Install."),
        ).toBeVisible();
        await expect(
            page.getByRole("link", { name: "Download the profile again" }),
        ).toHaveAttribute(
            "href",
            new RegExp(`^${baseURL}/api/me/device-enrollments/[^/]+/profile$`),
        );

        const back = await respondAsDevice(baseURL!, {
            udid: newUdid(),
            challenge,
            deviceName: "Iris’s iPhone",
        });
        expect(back).toBe("/?enrollment=received");
        await page.goto(back);
        await expect(
            page.getByRole("status").filter({ hasText: "Your device was received." }),
        ).toBeVisible();
        const device = page
            .getByRole("list", { name: "Your devices" })
            .getByRole("listitem")
            .filter({ hasText: "Iris’s iPhone" });
        await expect(device).toContainText("Waiting for the operator");
        await expect(device).toContainText(
            "Its identifier reached the server, and the server’s operator needs to finish registering it.",
        );

        // Enrollment isn't offered again, and pkg isn't offered before a build includes the device.
        await expect(page.getByRole("button", { name: "Enroll this iPhone" })).toHaveCount(0);
        await expect(
            page.getByRole("button", { name: "My iPhone is already registered" }),
        ).toHaveCount(0);
        await expect(page.getByRole("button", { name: "Install pkg" })).toHaveCount(0);
        await expect(installStep(page)).not.toContainText(/is ready|Installation requested/);

        // The same response again is refused: the enrollment works once.
        const again = await respondAsDevice(baseURL!, { udid: newUdid(), challenge });
        expect(again).toBe("/?enrollment=used");
        await page.goto(again);
        await expect(page.getByRole("alert")).toHaveText(
            "That enrollment was already completed. Start again to enroll another device.",
        );
    });

    test("“My iPhone is already registered” goes straight to installing pkg, and the page remembers it", async ({
        page,
        baseURL,
    }, testInfo) => {
        await joinAsNewMember(page, baseURL!, testInfo, "kian@example.test", "Kian Skips");
        await expect(page.getByRole("button", { name: "Enroll this iPhone" })).toBeVisible();
        await expect(page.getByRole("button", { name: "Install pkg" })).toHaveCount(0);

        await page.getByRole("button", { name: "My iPhone is already registered" }).click();
        await expect(
            page.getByRole("status").filter({ hasText: "pkg is offered without enrolling." }),
        ).toBeVisible();
        await expect(page.getByRole("button", { name: "Enroll this iPhone" })).toHaveCount(0);
        await expect(installStep(page)).not.toContainText(
            "can be installed once a build of it includes one of your devices",
        );

        await page.goto("/");
        await expect(
            page.getByRole("button", { name: "My iPhone is already registered" }),
        ).toHaveCount(0);
        await expect(page.getByText("You said your iPhone is already registered")).toBeVisible();
        const me = await (await page.request.get("/api/me")).json();
        expect(me.deviceEnrollmentSkipped).toBe(true);
    });
});

test.describe("on an iPhone that cannot run pkg", () => {
    test.use({ userAgent: IOS_26_SAFARI });

    test("the page offers neither enrollment nor installation", async ({
        page,
        baseURL,
    }, testInfo) => {
        await joinAsNewMember(page, baseURL!, testInfo, "olga@example.test", "Olga Older");
        await expect(page.getByRole("alert")).toContainText("This device runs iOS 26.");
        await expect(page.getByRole("button", { name: /^Enroll this/ })).toHaveCount(0);
        await expect(
            page.getByRole("button", { name: "My iPhone is already registered" }),
        ).toHaveCount(0);
        await expect(page.getByRole("button", { name: "Install pkg" })).toHaveCount(0);
    });
});

test("a computer's browser is told to open the page in Safari on the iPhone to enroll it", async ({
    page,
    baseURL,
}, testInfo) => {
    await joinAsNewMember(page, baseURL!, testInfo, "dana@example.test", "Dana Desktop");
    await expect(
        page.getByText("To enroll it, open this page in Safari on your iPhone."),
    ).toBeVisible();
    await expect(page.getByRole("button", { name: /^Enroll this/ })).toHaveCount(0);
    await expect(
        page.getByRole("button", { name: "My iPhone is already registered" }),
    ).toBeVisible();

    await page.goto("/settings/devices");
    await expect(
        page.getByText("To enroll an iPhone or iPad, open this page in Safari on it."),
    ).toBeVisible();
    await expect(page.getByRole("button", { name: /^Enroll this/ })).toHaveCount(0);
});

test.describe("on an iPad whose Safari presents itself as a Mac", () => {
    test.use({ userAgent: MAC_SAFARI, hasTouch: true });

    test("the page tells the iPad from a Mac by its touch screen and enrolls it", async ({
        page,
        baseURL,
    }, testInfo) => {
        await joinAsNewMember(page, baseURL!, testInfo, "ines@example.test", "Ines Tablet");
        await expect(
            page.getByText("To enroll it, open this page in Safari on your iPhone."),
        ).toBeHidden();
        await startEnrollment(page, "Enroll this iPad");
        await expect(
            page.getByText("Open Settings, tap Profile Downloaded, then Install."),
        ).toBeVisible();

        await page.goto("/settings/devices");
        await expect(page.getByRole("button", { name: "Enroll this iPad" })).toBeVisible();
        await expect(
            page.getByText("To enroll an iPhone or iPad, open this page in Safari on it."),
        ).toBeHidden();
    });
});

test.describe("in Safari on a Mac", () => {
    test.use({ userAgent: MAC_SAFARI });

    test("the page offers no enrollment, as a Mac has no touch screen", async ({
        page,
        baseURL,
    }, testInfo) => {
        await joinAsNewMember(page, baseURL!, testInfo, "milo@example.test", "Milo Mac");
        await expect(
            page.getByText("To enroll it, open this page in Safari on your iPhone."),
        ).toBeVisible();
        await expect(page.getByRole("button", { name: /^Enroll this/ })).toHaveCount(0);

        await page.goto("/settings/devices");
        await expect(
            page.getByText("To enroll an iPhone or iPad, open this page in Safari on it."),
        ).toBeVisible();
        await expect(page.getByRole("button", { name: /^Enroll this/ })).toHaveCount(0);
    });
});
