import type { Group } from "../api/generated";
import { listGroups } from "../api/generated";
import type { Client } from "../api/generated/client";

/** Every group, All members first, reading page by page. */
export async function allGroups(api: Client): Promise<Group[]> {
    const groups: Group[] = [];
    let cursor: string | undefined;
    do {
        const { data } = await listGroups({
            client: api,
            query: { limit: 100, ...(cursor === undefined ? {} : { cursor }) },
            throwOnError: true,
        });
        groups.push(...data.items);
        cursor = data.nextCursor ?? undefined;
    } while (cursor !== undefined);
    return groups;
}
