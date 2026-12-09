import type { App } from "../api/generated";
import { listApps } from "../api/generated";
import type { Client } from "../api/generated/client";

/** The catalog's app with this signing team and bundle identifier, reading page by page. */
export async function findApp(
    api: Client,
    identity: { teamId: string; bundleId: string },
): Promise<App | null> {
    let cursor: string | undefined;
    do {
        const { data } = await listApps({
            client: api,
            query: { limit: 100, ...(cursor === undefined ? {} : { cursor }) },
            throwOnError: true,
        });
        const app = data.items.find(
            item => item.teamId === identity.teamId && item.bundleId === identity.bundleId,
        );
        if (app !== undefined) {
            return app;
        }
        cursor = data.nextCursor ?? undefined;
    } while (cursor !== undefined);
    return null;
}
