import { createHash } from "node:crypto";

import { test as base, expect, type Page } from "@playwright/test";

import { type Harness } from "./stores";

// Navigations the browser hands to another app: iOS installation, pkg's connection link and
// authenticator apps. Chromium has no handler for them and logs that; iOS would open them.
const EXTERNAL_SCHEMES = /Failed to launch '(itms-services|pkg-store|otpauth):/;

// Where each runtime learns the client's address: Cloudflare's header (miniflare keeps one the
// client sends), or a trusted proxy's X-Forwarded-For on Node (its e2e server trusts 127.0.0.1).
const CLIENT_ADDRESS_HEADER: Record<Harness, string> = {
    workerd: "cf-connecting-ip",
    node: "x-forwarded-for",
};

/** A private address of the test's own, so tests do not share the store's per-client rate limits. */
function clientAddress(testId: string): string {
    const digest = createHash("sha256").update(testId).digest();
    return `10.${digest[0]}.${digest[1]}.${digest[2]}`;
}

export const test = base.extend<{ consoleErrors: string[]; harness: Harness }>({
    harness: async ({}, use, testInfo) => {
        await use(testInfo.project.metadata.harness as Harness);
    },
    // Applies to the test's page and to every context the test opens with `browser.newContext()`.
    extraHTTPHeaders: async ({}, use, testInfo) => {
        const harness = testInfo.project.metadata.harness as Harness;
        await use({ [CLIENT_ADDRESS_HEADER[harness]]: clientAddress(testInfo.testId) });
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

export { expect };

/**
 * Opens a signed-in page and waits until it has hydrated, which the header's "Sign out" button
 * shows by becoming enabled. Before that a toggled `<details>` can be put back as the server
 * rendered it, so a test that opens one must wait.
 */
export async function openHydrated(page: Page, path: string): Promise<void> {
    await page.goto(path);
    await expect(page.getByRole("button", { name: "Sign out" })).toBeEnabled();
}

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

/** A PNG photo for the profile-image flows: a screenshot of a square painted with `background`. */
export async function photo(
    page: Page,
    background = "linear-gradient(90deg,#3b5bdb,#e64980)",
): Promise<Buffer> {
    const scratch = await page.context().newPage();
    await scratch.setContent(
        `<div style="width:600px;height:400px;background:${background}"></div>`,
    );
    const png = await scratch.screenshot({ clip: { x: 8, y: 8, width: 600, height: 400 } });
    await scratch.close();
    return png;
}
