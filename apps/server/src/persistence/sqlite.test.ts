import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { sql } from "drizzle-orm";
import { sqliteTable, text } from "drizzle-orm/sqlite-core";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { openSqlitePersistence, type SqlitePersistence } from "./sqlite";

const items = sqliteTable("items", { id: text().primaryKey() });

let directory: string;
let migrations: string;
let sqlite: SqlitePersistence;

beforeEach(async () => {
    directory = await mkdtemp(join(tmpdir(), "server-sqlite-"));
    migrations = join(directory, "drizzle");
    await writeMigration("20261208000000_items", "CREATE TABLE `items` (`id` text PRIMARY KEY);");
    sqlite = openSqlitePersistence({ path: join(directory, "server.sqlite"), migrations });
});

afterEach(async () => {
    sqlite.close();
    await rm(directory, { recursive: true, force: true });
});

async function writeMigration(name: string, statements: string) {
    await mkdir(join(migrations, name), { recursive: true });
    await writeFile(join(migrations, name, "migration.sql"), statements);
}

async function ids(): Promise<string[]> {
    const rows = await sqlite.persistence.db.select().from(items).orderBy(items.id);
    return rows.map(row => row.id);
}

describe("openSqlitePersistence", () => {
    it("applies the migrations before use, once", async () => {
        await sqlite.persistence.db.insert(items).values({ id: "a" });
        sqlite.close();
        await writeMigration(
            "20261209000000_more",
            "ALTER TABLE `items` ADD `note` text;--> statement-breakpoint\nCREATE INDEX `items_note` ON `items` (`note`);",
        );

        sqlite = openSqlitePersistence({ path: join(directory, "server.sqlite"), migrations });

        expect(await ids()).toEqual(["a"]);
        const columns = await sqlite.persistence.db.all(
            sql`SELECT name FROM pragma_table_info('items')`,
        );
        expect(columns).toEqual([{ name: "id" }, { name: "note" }]);
    });

    it("commits every statement of an atomic unit together", async () => {
        const { db } = sqlite.persistence;
        await sqlite.persistence.atomic([
            db.insert(items).values({ id: "a" }),
            db.insert(items).values({ id: "b" }),
        ]);

        expect(await ids()).toEqual(["a", "b"]);
    });

    it("rolls the whole unit back when a guard fails, keeping SQLite's constraint error", async () => {
        const { db } = sqlite.persistence;
        await db.insert(items).values({ id: "taken" });

        const unit = sqlite.persistence.atomic([
            db.insert(items).values({ id: "new" }),
            db.insert(items).values({ id: "taken" }),
        ]);

        await expect(unit).rejects.toThrow(/constraint failed/);
        expect(await ids()).toEqual(["taken"]);
    });

    it("lets no other statement into a unit's transaction", async () => {
        const { db } = sqlite.persistence;
        await db.insert(items).values({ id: "taken" });

        const failing = sqlite.persistence.atomic([
            db.insert(items).values({ id: "a" }),
            db.insert(items).values({ id: "taken" }),
        ]);
        const concurrent = db
            .insert(items)
            .values({ id: "concurrent" })
            .then(() => "written");

        await expect(failing).rejects.toThrow(/constraint failed/);
        expect(await concurrent).toBe("written");
        expect(await ids()).toEqual(["concurrent", "taken"]);
    });

    it("refuses an empty unit", async () => {
        await expect(sqlite.persistence.atomic([])).rejects.toThrow(/needs a statement/);
    });

    it("keeps committed writes in the file across reopening", async () => {
        const { db } = sqlite.persistence;
        await sqlite.persistence.atomic([db.insert(items).values({ id: "durable" })]);
        sqlite.close();

        sqlite = openSqlitePersistence({ path: join(directory, "server.sqlite"), migrations });

        expect(await ids()).toEqual(["durable"]);
    });
});
