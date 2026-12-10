import { randomBytes } from "node:crypto";
import { readFile } from "node:fs/promises";

import { buildDeviceResponse, type DeviceResponseOptions } from "@gotpkg/server-core/testing";
import { expect, type Page, request } from "@playwright/test";

/** Safari on an iPhone with iOS 27, whose OS token is frozen at 18.x. */
export const IOS_27_SAFARI =
    "Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/27.3 Mobile/15E148 Safari/604.1";

/** Safari on an iPhone with iOS 26, which pkg doesn't run on. */
export const IOS_26_SAFARI =
    "Mozilla/5.0 (iPhone; CPU iPhone OS 18_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.1 Mobile/15E148 Safari/604.1";

/** Safari on a Mac, as Safari on an iPad also presents itself by default. */
export const MAC_SAFARI =
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/27.0 Safari/605.1.15";

/** A UDID in the newer form, 8 and 16 hexadecimal digits, unique to the test. */
export function newUdid(): string {
    return `00008140-${randomBytes(8).toString("hex").toUpperCase()}`;
}

/**
 * Presses `button`, which starts an enrollment, and returns the challenge in the profile the page
 * then hands to Safari. Chromium downloads the profile, where Safari would offer to install it.
 */
export async function startEnrollment(page: Page, button: string): Promise<string> {
    const download = page.waitForEvent("download");
    await page.getByRole("button", { name: button }).click();
    const profile = await readFile(await (await download).path());
    const challenge = /<key>Challenge<\/key>\s*<string>([^<]+)<\/string>/.exec(
        profile.toString("latin1"),
    )?.[1];
    expect(challenge, "the enrollment profile's challenge").toBeDefined();
    return challenge!;
}

/**
 * Sends the device's answer as iOS Settings does once the profile is installed, without the
 * member's session, and returns the page the server sends Safari back to.
 */
export async function respondAsDevice(
    baseURL: string,
    device: DeviceResponseOptions,
): Promise<string> {
    const ios = await request.newContext({ baseURL, storageState: { cookies: [], origins: [] } });
    const response = await ios.post("/api/device-enrollments/responses", {
        data: Buffer.from(buildDeviceResponse(device)),
        headers: { "content-type": "application/pkcs7-signature" },
        maxRedirects: 0,
    });
    expect(response.status(), await response.text()).toBe(301);
    const location = new URL(response.headers().location!, baseURL);
    await ios.dispose();
    return `${location.pathname}${location.search}`;
}
