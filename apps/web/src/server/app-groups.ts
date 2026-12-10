import { getApp, setAppGroups } from "../api/generated";
import type { Client } from "../api/generated/client";

/**
 * Adds one group to the groups that may download an app, or removes it, keeping the others.
 * Returns the API's refusal, or undefined once the app's groups are saved. The API only replaces
 * an app's groups, so a change another administrator saves between the read and the write is lost.
 */
export async function changeAppGroup(
    api: Client,
    appId: string,
    groupId: string,
    change: "add" | "remove",
): Promise<unknown> {
    const app = await getApp({ client: api, path: { appId } });
    if (app.data === undefined) {
        return app.error;
    }
    const others = (app.data.groups ?? []).map(group => group.id).filter(id => id !== groupId);
    const { error } = await setAppGroups({
        client: api,
        path: { appId },
        body: { groupIds: change === "add" ? [...others, groupId] : others },
    });
    return error;
}
