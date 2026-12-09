import { DatabaseSync, type SQLInputValue } from "node:sqlite";

import type { AtomicStatement, Persistence } from "@gotpkg/server-core";
import { drizzle } from "drizzle-orm/node-sqlite";
import { migrate } from "drizzle-orm/node-sqlite/migrator";

export interface SqlitePersistence {
    persistence: Persistence;
    close(): void;
}

export interface SqliteOptions {
    /** The database file on the persistent volume. */
    path: string;
    /** services/api/drizzle: the same migrations D1 receives. */
    migrations: string;
}

/** What drizzle's own batch implementations read from each statement: its SQL and bound values. */
interface PreparableStatement {
    _prepare(): { getQuery(): { sql: string; params: unknown[] } };
}

/**
 * The server's SQLite database on one connection, migrated before it is returned. An atomic unit
 * runs synchronously between BEGIN and COMMIT, so no other statement can reach the connection
 * while its transaction is open.
 */
export function openSqlitePersistence({ path, migrations }: SqliteOptions): SqlitePersistence {
    const client = new DatabaseSync(path);
    client.exec("PRAGMA journal_mode = WAL");
    // A publication the API acknowledged must survive power loss, not only a process crash.
    client.exec("PRAGMA synchronous = FULL");
    client.exec("PRAGMA foreign_keys = ON");
    client.exec("PRAGMA busy_timeout = 5000");
    const db = drizzle({ client });
    migrate(db, { migrationsFolder: migrations });

    return {
        persistence: {
            db,
            async atomic(statements: readonly AtomicStatement[]) {
                if (statements.length === 0) throw new Error("An atomic unit needs a statement.");
                runInTransaction(client, statements as unknown as readonly PreparableStatement[]);
            },
        },
        close: () => client.close(),
    };
}

function runInTransaction(client: DatabaseSync, statements: readonly PreparableStatement[]) {
    client.exec("BEGIN IMMEDIATE");
    try {
        for (const statement of statements) {
            const { sql, params } = statement._prepare().getQuery();
            client.prepare(sql).run(...(params as SQLInputValue[]));
        }
        client.exec("COMMIT");
    } catch (error) {
        client.exec("ROLLBACK");
        throw error;
    }
}
