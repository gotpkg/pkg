import { and, count, eq, sql } from "drizzle-orm";

import type { ServerContext } from "../context";
import { notificationOutbox, pushSubscriptions } from "../db/delivery";
import { allowList } from "../db/membership";
import type { AtomicStatement } from "../ports";

/**
 * One outbox row per push subscription of an active member, written inside the publication's
 * atomic unit. The dedupe key makes enqueueing the same publication twice a no-op.
 */
export function enqueuePublication(
    context: ServerContext,
    publication: { readonly appId: string; readonly artifactId: string },
): AtomicStatement {
    const { db } = context.persistence;
    const now = context.clock.now().getTime();
    return db
        .insert(notificationOutbox)
        .select(builder =>
            builder
                .select({
                    id: sql<string>`'ntf_' || lower(hex(randomblob(16)))`.as("id"),
                    dedupeKey:
                        sql<string>`'publication:' || ${publication.artifactId} || ':' || ${pushSubscriptions.id}`.as(
                            "dedupe_key",
                        ),
                    appId: sql<string>`${publication.appId}`.as("app_id"),
                    artifactId: sql<string>`${publication.artifactId}`.as("artifact_id"),
                    memberId: pushSubscriptions.memberId,
                    subscriptionId: sql<string>`${pushSubscriptions.id}`.as("subscription_id"),
                    environment: pushSubscriptions.environment,
                    state: sql<"pending">`'pending'`.as("state"),
                    attempts: sql<number>`0`.as("attempts"),
                    nextAttemptAt: sql<Date>`${now}`.as("next_attempt_at"),
                    leaseOwner: sql<null>`null`.as("lease_owner"),
                    leaseUntil: sql<null>`null`.as("lease_until"),
                    lastError: sql<null>`null`.as("last_error"),
                    createdAt: sql<Date>`${now}`.as("created_at"),
                    updatedAt: sql<Date>`${now}`.as("updated_at"),
                })
                .from(pushSubscriptions)
                .innerJoin(
                    allowList,
                    and(
                        eq(allowList.memberId, pushSubscriptions.memberId),
                        eq(allowList.state, "active"),
                    ),
                ),
        )
        .onConflictDoNothing();
}

export async function queuedRecipients(
    context: ServerContext,
    artifactId: string,
): Promise<number> {
    const [row] = await context.persistence.db
        .select({ total: count() })
        .from(notificationOutbox)
        .where(eq(notificationOutbox.artifactId, artifactId));
    return row?.total ?? 0;
}
