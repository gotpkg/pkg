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

/** Joins from an invitation link with `name` and skips choosing a sign-in method. */
export async function join(page: Page, link: string, name: string): Promise<void> {
    await page.goto(link);
    await page.getByLabel("Your name").fill(name);
    await page.getByRole("button", { name: "Join" }).click();
    await page.getByRole("button", { name: "Skip for now" }).click();
    await expect(page.getByRole("heading", { name: "Apps", exact: true })).toBeVisible();
}
