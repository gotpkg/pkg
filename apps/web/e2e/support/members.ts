import type { APIRequestContext, Page } from "@playwright/test";
import { expect } from "@playwright/test";

/** Lists `email` as a member and returns the invitation link to open. */
export async function invitationLink(admin: APIRequestContext, email: string): Promise<string> {
    const response = await admin.put(`/api/members/${encodeURIComponent(email)}`, {
        data: { delivery: "link" },
    });
    expect(response.status(), await response.text()).toBe(200);
    return (await response.json()).invitationUrl as string;
}

/** Joins from an invitation link with `name`, skips choosing a sign-in method, and lands home. */
export async function join(page: Page, link: string, name: string): Promise<void> {
    await page.goto(link);
    await page.getByLabel("Your name").fill(name);
    await page.getByRole("button", { name: "Join" }).click();
    await page.getByRole("link", { name: "Continue" }).click();
    await expect(page.getByRole("heading", { name: /^Get pkg/, level: 1 })).toBeVisible();
}

/** The header's link to the account settings, named for the member it belongs to. */
export function accountLink(page: Page, name: string) {
    return page.getByRole("link", { name: `Account settings for ${name}` });
}
