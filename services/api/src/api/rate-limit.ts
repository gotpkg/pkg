import type { ServerDatabase } from "@gotpkg/server-core";

import { rateLimit } from "@gotpkg/server-core/db";
import { sql } from "drizzle-orm";

export type RateLimitRule = { windowMs: number; max: number };

/** The update protocol's budget per update credential, shared by every app reading it. */
export const UPDATE_RATE_LIMIT: RateLimitRule = { windowMs: 60_000, max: 60 };

/**
 * Counts one request against a fixed window in the database, so every isolate and process of a
 * server shares the count. Uses Better Auth's rate-limit table under keys Better Auth never makes.
 * Returns how many seconds to wait, or null when the request is within the budget.
 */
export async function consumeRateLimit(
    db: ServerDatabase,
    key: string,
    now: Date,
    rule: RateLimitRule,
): Promise<number | null> {
    const at = now.getTime();
    const windowStart = at - rule.windowMs;
    const expired = sql`${rateLimit.lastRequest} <= ${windowStart}`;
    const [window] = await db
        .insert(rateLimit)
        .values({ id: key, key, count: 1, lastRequest: at })
        .onConflictDoUpdate({
            target: rateLimit.key,
            set: {
                count: sql`case when ${expired} then 1 else ${rateLimit.count} + 1 end`,
                lastRequest: sql`case when ${expired} then ${at} else ${rateLimit.lastRequest} end`,
            },
        })
        .returning({ count: rateLimit.count, startedAt: rateLimit.lastRequest });
    if (window === undefined || window.count <= rule.max) {
        return null;
    }
    return Math.max(1, Math.ceil((window.startedAt + rule.windowMs - at) / 1000));
}
