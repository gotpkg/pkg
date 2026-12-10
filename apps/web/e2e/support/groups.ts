import type { APIRequestContext } from "@playwright/test";
import { expect } from "@playwright/test";

/** Creates a custom group through the API and returns its ID. */
export async function createGroup(admin: APIRequestContext, name: string): Promise<string> {
    const response = await admin.post("/api/groups", { data: { name } });
    expect(response.status(), await response.text()).toBe(201);
    return (await response.json()).id as string;
}

/** Replaces the groups that may download an app. */
export async function setAppGroups(
    admin: APIRequestContext,
    appId: string,
    groupIds: string[],
): Promise<void> {
    const response = await admin.put(`/api/apps/${appId}/groups`, { data: { groupIds } });
    expect(response.status(), await response.text()).toBe(200);
}

/** The IDs of the groups that may download an app, as the API tells an administrator. */
export async function appGroupIds(admin: APIRequestContext, appId: string): Promise<string[]> {
    const response = await admin.get(`/api/apps/${appId}`);
    expect(response.status(), await response.text()).toBe(200);
    return ((await response.json()).groups as { id: string }[]).map(group => group.id);
}

/** The addresses a group lists, as the API tells an administrator (its first page). */
export async function groupAddresses(admin: APIRequestContext, groupId: string): Promise<string[]> {
    const response = await admin.get(`/api/groups/${groupId}/members?limit=100`);
    expect(response.status(), await response.text()).toBe(200);
    return ((await response.json()).items as { email: string }[]).map(member => member.email);
}
