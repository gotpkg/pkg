import { and, eq, sql } from "drizzle-orm";

import type { ServerContext } from "../context";
import { webhookDeliveries, webhookEndpoints, type WebhookEventType } from "../db/webhooks";
import type { AtomicStatement } from "../ports";

export interface WebhookEvent {
    /** Identifies the event, such as `device.enabled:<device id>`; recording it again adds nothing. */
    readonly key: string;
    readonly type: WebhookEventType;
    /** The body's `data`. */
    readonly data: Record<string, unknown>;
}

/**
 * One delivery for each enabled endpoint that receives the event's type, for the atomic write
 * that records whatever caused the event.
 */
export function webhookEventStatement(
    context: ServerContext,
    event: WebhookEvent,
): AtomicStatement {
    const { db } = context.persistence;
    const now = context.clock.now().getTime();
    return db
        .insert(webhookDeliveries)
        .select(builder =>
            builder
                .select({
                    id: sql<string>`'whd_' || lower(hex(randomblob(16)))`.as("id"),
                    endpointId: webhookEndpoints.id,
                    dedupeKey: sql<string>`${event.key} || ':' || ${webhookEndpoints.id}`.as(
                        "dedupe_key",
                    ),
                    event: sql<string>`${event.type}`.as("event"),
                    data: sql<string>`${JSON.stringify(event.data)}`.as("data"),
                    state: sql<"pending">`'pending'`.as("state"),
                    attempts: sql<number>`0`.as("attempts"),
                    nextAttemptAt: sql<Date>`${now}`.as("next_attempt_at"),
                    leaseOwner: sql<null>`null`.as("lease_owner"),
                    leaseUntil: sql<null>`null`.as("lease_until"),
                    lastStatus: sql<null>`null`.as("last_status"),
                    lastError: sql<null>`null`.as("last_error"),
                    createdAt: sql<Date>`${now}`.as("created_at"),
                    updatedAt: sql<Date>`${now}`.as("updated_at"),
                })
                .from(webhookEndpoints)
                .where(
                    and(
                        eq(webhookEndpoints.enabled, true),
                        sql`exists (select 1 from json_each(${webhookEndpoints.events}) where value = ${event.type})`,
                    ),
                ),
        )
        .onConflictDoNothing();
}
