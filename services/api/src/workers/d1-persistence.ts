import type { AtomicStatement, Persistence } from "@gotpkg/server-core";

import { drizzle } from "drizzle-orm/d1";

/**
 * Persistence over a D1 binding. D1 has no interactive transactions, so an atomic unit is one
 * batch: D1 runs a batch as a single implicit transaction and rolls every statement back when one
 * fails, rejecting with the driver's error, whose message keeps SQLite's "constraint failed".
 */
export function d1Persistence(d1: D1Database): Persistence {
    const db = drizzle(d1);
    return {
        db,
        async atomic(statements: readonly AtomicStatement[]) {
            const [first, ...rest] = statements;
            if (first === undefined) {
                throw new Error("An atomic unit needs at least one statement");
            }
            await db.batch([first, ...rest]);
        },
    };
}
