import type { GroupReference } from "../api/generated";
import { getApp, setAppGroups } from "../api/generated";
import type { Client } from "../api/generated/client";
import { appGroupChange, appGroups } from "../lib/groups";

/**
 * What changing one group of an app came to: saved; not yet, because the administrator must first
 * agree to what it does to `groups` (`appGroupChange`); or refused by the API. `askedAgain` says
 * the administrator agreed to a question the app's groups have changed since.
 */
export type AppGroupChange =
    | { outcome: "saved" }
    | {
          outcome: "confirm";
          change: "add" | "remove";
          app: { id: string; name: string };
          groups: GroupReference[];
          askedAgain: boolean;
      }
    | { outcome: "refused"; problem: unknown };

/**
 * Adds an app to a group, or removes it from one, as `appGroupChange` decides from the app's
 * groups now, saving only what the administrator `agreed` to. The API only replaces an app's
 * groups, so a change another administrator saves between the read and the write is lost.
 */
export async function changeAppGroup(
    api: Client,
    appId: string,
    group: Pick<GroupReference, "id" | "builtIn">,
    change: "add" | "remove",
    agreed: readonly string[],
): Promise<AppGroupChange> {
    const app = await getApp({ client: api, path: { appId } });
    if (app.data === undefined) {
        return { outcome: "refused", problem: app.error };
    }
    const { groupIds, ask } = appGroupChange(appGroups(app.data), group, change, agreed);
    if (ask.length > 0) {
        const { id, name } = app.data;
        const askedAgain = agreed.length > 0;
        return { outcome: "confirm", change, app: { id, name }, groups: ask, askedAgain };
    }
    const { error } = await setAppGroups({ client: api, path: { appId }, body: { groupIds } });
    return error === undefined ? { outcome: "saved" } : { outcome: "refused", problem: error };
}
