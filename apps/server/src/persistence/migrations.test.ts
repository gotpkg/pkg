import { cp, mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { appGroups, apps } from "@gotpkg/server-core/db";
import { afterEach, expect, it } from "vitest";

import { openSqlitePersistence } from "./sqlite";

const shipped = fileURLToPath(new URL("../../../../services/api/drizzle", import.meta.url));
let directory: string | undefined;

afterEach(async () => {
    if (directory) await rm(directory, { recursive: true, force: true });
});

it("gives every app of a server that predates groups the All members group", async () => {
    directory = await mkdtemp(join(tmpdir(), "server-migrations-"));
    const migrations = join(directory, "drizzle");
    const names = (await readdir(shipped)).sort();
    const groupsMigration = names.findIndex(name => name.endsWith("_member_groups"));
    expect(groupsMigration).toBeGreaterThan(0);
    for (const name of names.slice(0, groupsMigration)) {
        await cp(join(shipped, name), join(migrations, name), { recursive: true });
    }
    const path = join(directory, "server.sqlite");
    const before = openSqlitePersistence({ path, migrations });
    const now = new Date("2026-12-01T00:00:00Z");
    await before.persistence.db.insert(apps).values({
        id: "app_existing",
        teamId: "ABCDE12345",
        bundleId: "com.example.boxie",
        name: "Boxie",
        createdAt: now,
        updatedAt: now,
    });
    before.close();

    const upgraded = openSqlitePersistence({ path, migrations: shipped });
    try {
        expect(await upgraded.persistence.db.select().from(appGroups)).toEqual([
            { appId: "app_existing", groupId: "all-members" },
        ]);
    } finally {
        upgraded.close();
    }
});
