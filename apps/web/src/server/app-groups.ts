import type { GroupReference } from "../api/generated";
import { getApp, setAppGroups } from "../api/generated";
import type { Client } from "../api/generated/client";
import { appGroups, groupsAfterAdding } from "../lib/groups";

/**
 * What changing one group of an app came to: saved; not yet, because adding the app to the group
 * takes it out of `leaves` and the administrator has not confirmed that; or refused by the API.
 */
export type AppGroupChange =
    | { outcome: "saved" }
    | { outcome: "confirm"; app: { id: string; name: string }; leaves: GroupReference[] }
    | { outcome: "refused"; problem: unknown };

/**
 * Adds an app to a group, or removes it from one. Removing keeps the app's other groups, and so
 * does adding, except that All members is never combined with a custom group (`groupsAfterAdding`):
 * an addition that takes the app out of other groups is saved only once `confirmed`. The API only
 * replaces an app's groups, so a change another administrator saves between the read and the write
 * is lost.
 */
export async function changeAppGroup(
    api: Client,
    appId: string,
    group: Pick<GroupReference, "id" | "builtIn">,
    change: "add" | "remove",
    confirmed: boolean,
): Promise<AppGroupChange> {
    const app = await getApp({ client: api, path: { appId } });
    if (app.data === undefined) {
        return { outcome: "refused", problem: app.error };
    }
    const current = appGroups(app.data);
    let groupIds = current.map(other => other.id).filter(id => id !== group.id);
    if (change === "add") {
        const after = groupsAfterAdding(current, group);
        if (after.leaves.length > 0 && !confirmed) {
            const { id, name } = app.data;
            return { outcome: "confirm", app: { id, name }, leaves: after.leaves };
        }
        groupIds = after.groupIds;
    }
    const { error } = await setAppGroups({ client: api, path: { appId }, body: { groupIds } });
    return error === undefined ? { outcome: "saved" } : { outcome: "refused", problem: error };
}
