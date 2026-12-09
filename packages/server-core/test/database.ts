import { DatabaseSync, type SQLInputValue } from "node:sqlite";

import { drizzle } from "drizzle-orm/node-sqlite";

import type { AtomicStatement, Persistence } from "../src/ports";
import { schemaStatements } from "./schema-sql";

let statements: Promise<string[]> | undefined;

interface Compilable {
    toSQL(): { sql: string; params: unknown[] };
}

/**
 * A fresh in-memory SQLite database with the server's schema, behaving like the Node harness:
 * each atomic unit runs synchronously in one transaction, so no other statement can interleave,
 * and a failure surfaces as the driver's own error.
 */
export async function memoryPersistence(): Promise<Persistence> {
    statements ??= schemaStatements();
    const client = new DatabaseSync(":memory:");
    client.exec("PRAGMA foreign_keys = ON");
    for (const statement of await statements) client.exec(statement);
    const db = drizzle({ client });
    const run = (unit: AtomicStatement) => {
        const { sql, params } = (unit as unknown as Compilable).toSQL();
        client.prepare(sql).run(...(params as SQLInputValue[]));
    };
    return {
        db,
        async atomic(units) {
            client.exec("BEGIN IMMEDIATE");
            try {
                units.forEach(run);
                client.exec("COMMIT");
            } catch (error) {
                client.exec("ROLLBACK");
                throw error;
            }
        },
    };
}
