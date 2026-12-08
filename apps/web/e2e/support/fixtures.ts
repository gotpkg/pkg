import { test as base, type Page } from "@playwright/test";

import { type Harness } from "./stores";

// Navigations the browser hands to another app: iOS installation, pkg's connection link and
// authenticator apps. Chromium has no handler for them and logs that; iOS would open them.
const EXTERNAL_SCHEMES = /Failed to launch '(itms-services|pkg-store|otpauth):/;

export const test = base.extend<{ consoleErrors: string[]; harness: Harness }>({
    harness: async ({}, use, testInfo) => {
        await use(testInfo.project.metadata.harness as Harness);
    },
    // Every test fails on a console error or an uncaught exception, in the server-rendered page
    // and after hydration. Refused API requests are the tests' own assertions, not page errors.
    consoleErrors: [
        async ({ page }, use) => {
            const errors: string[] = [];
            page.on("console", message => {
                const refusedApiCall =
                    message.text().startsWith("Failed to load resource") &&
                    new URL(message.location().url || "http://x/").pathname.startsWith("/api/");
                if (
                    message.type() === "error" &&
                    !refusedApiCall &&
                    !EXTERNAL_SCHEMES.test(message.text())
                ) {
                    errors.push(message.text());
                }
            });
            page.on("pageerror", error => errors.push(error.message));
            await use(errors);
            base.expect(errors).toEqual([]);
        },
        { auto: true },
    ],
});

export { expect } from "@playwright/test";

/** Gives the page Chromium's virtual platform authenticator, which holds its passkeys. */
export async function withVirtualAuthenticator(page: Page): Promise<void> {
    const cdp = await page.context().newCDPSession(page);
    await cdp.send("WebAuthn.enable");
    await cdp.send("WebAuthn.addVirtualAuthenticator", {
        options: {
            protocol: "ctap2",
            transport: "internal",
            hasResidentKey: true,
            hasUserVerification: true,
            isUserVerified: true,
            automaticPresenceSimulation: true,
        },
    });
}

/** A PNG photo for the profile-image flows: a screenshot of a colored square. */
export async function photo(page: Page): Promise<Buffer> {
    const scratch = await page.context().newPage();
    await scratch.setContent(
        '<div style="width:600px;height:400px;background:linear-gradient(90deg,#3b5bdb,#e64980)"></div>',
    );
    const png = await scratch.screenshot({ clip: { x: 8, y: 8, width: 600, height: 400 } });
    await scratch.close();
    return png;
}
