import type { App } from "../api/generated";
import { listApps } from "../api/generated";
import type { Client } from "../api/generated/client";

/** Every app the caller can see, reading page by page. */
export async function allApps(api: Client): Promise<App[]> {
    const apps: App[] = [];
    let cursor: string | undefined;
    do {
        const { data } = await listApps({
            client: api,
            query: { limit: 100, ...(cursor === undefined ? {} : { cursor }) },
            throwOnError: true,
        });
        apps.push(...data.items);
        cursor = data.nextCursor ?? undefined;
    } while (cursor !== undefined);
    return apps;
}
