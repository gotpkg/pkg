import { sql, type SQL } from "drizzle-orm";

import { writeGuard } from "../db/delivery";
import type { AtomicStatement, Persistence, ServerDatabase } from "../ports";

/**
 * A statement that aborts its atomic unit unless `condition` is true when it runs. A NULL
 * condition counts as false.
 */
export function guard(db: ServerDatabase, condition: SQL): AtomicStatement {
    return db.insert(writeGuard).select(sql`select 1 where (${condition}) is not true`);
}

/**
 * Runs the statements as one unit. Resolves false when a guard or another constraint rejected
 * it, so nothing changed; any other failure propagates.
 */
export async function commit(
    persistence: Persistence,
    statements: readonly AtomicStatement[],
): Promise<boolean> {
    try {
        await persistence.atomic(statements);
        return true;
    } catch (error) {
        if (isConstraintViolation(error)) return false;
        throw error;
    }
}

function isConstraintViolation(error: unknown): boolean {
    for (let current = error, depth = 0; current instanceof Error && depth < 8; depth++) {
        if (/constraint failed|SQLITE_CONSTRAINT/i.test(current.message)) return true;
        current = current.cause;
    }
    return false;
}
