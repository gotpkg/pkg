import { and, asc, eq, inArray, isNull, lte, or } from "drizzle-orm";

import { memberAppAccess } from "../access/rule";
import type { ServerContext } from "../context";
import { apps, artifacts } from "../db/catalog";
import { notificationOutbox, pushSubscriptions } from "../db/delivery";
import { allowList } from "../db/membership";
import type { AtomicStatement, PushDelivery, PushDeliveryResult } from "../ports";
import { newId } from "../tokens";
import { retryDelayMs } from "./backoff";
import { notificationDetails, sealNotificationDetails } from "./seal";

export interface DrainSummary {
    readonly claimed: number;
    readonly accepted: number;
    readonly retrying: number;
    readonly tokenInvalidated: number;
    readonly failed: number;
    readonly cancelled: number;
}

type OutboxRow = typeof notificationOutbox.$inferSelect;
type Outcome =
    | PushDeliveryResult
    | { readonly id: string; readonly outcome: "cancelled"; readonly reason: string };

/**
 * Sends due notifications once each, under a lease, so concurrent or restarted drains never send
 * the same row twice at a time. Transient failures retry with bounded exponential backoff;
 * invalid tokens lose their subscription; permanent failures stay visible to administrators.
 * Delivery is at least once: APNs acceptance is not proof the phone showed it.
 */
export async function drainNotifications(context: ServerContext): Promise<DrainSummary> {
    const owner = newId(context.random, "drain");
    const claimed = await claim(context, owner);
    if (claimed.length === 0) return summarize([]);
    const recipients = await loadRecipients(context, claimed);
    const outcomes: Outcome[] = [];
    const deliveries: PushDelivery[] = [];
    for (const row of claimed) {
        const recipient = recipients.get(row.id);
        if (recipient) deliveries.push(recipient);
        else
            outcomes.push({
                id: row.id,
                outcome: "cancelled",
                reason: "The member unsubscribed, was removed, or lost access to the app.",
            });
    }
    outcomes.push(...(await send(context, deliveries)));
    await context.persistence.atomic(
        outcomes.flatMap(outcome => applyOutcome(context, owner, claimed, outcome)),
    );
    return summarize(outcomes);
}

async function claim(context: ServerContext, owner: string): Promise<OutboxRow[]> {
    const { db } = context.persistence;
    const { limits } = context.config;
    const now = context.clock.now();
    const due = and(
        eq(notificationOutbox.state, "pending"),
        lte(notificationOutbox.nextAttemptAt, now),
        or(isNull(notificationOutbox.leaseUntil), lte(notificationOutbox.leaseUntil, now)),
    );
    const candidates = db
        .select({ id: notificationOutbox.id })
        .from(notificationOutbox)
        .where(due)
        .orderBy(asc(notificationOutbox.nextAttemptAt))
        .limit(limits.notificationBatchSize);
    // One statement takes the lease, so two drains never claim the same row.
    await db
        .update(notificationOutbox)
        .set({
            leaseOwner: owner,
            leaseUntil: new Date(now.getTime() + limits.notificationLeaseMs),
        })
        .where(and(inArray(notificationOutbox.id, candidates), due));
    return db.select().from(notificationOutbox).where(eq(notificationOutbox.leaseOwner, owner));
}

async function loadRecipients(
    context: ServerContext,
    rows: readonly OutboxRow[],
): Promise<Map<string, PushDelivery>> {
    const { db } = context.persistence;
    const found = await db
        .select({
            row: notificationOutbox,
            subscription: pushSubscriptions,
            app: apps,
            artifact: artifacts,
        })
        .from(notificationOutbox)
        .innerJoin(pushSubscriptions, eq(pushSubscriptions.id, notificationOutbox.subscriptionId))
        .innerJoin(
            allowList,
            and(eq(allowList.memberId, notificationOutbox.memberId), eq(allowList.state, "active")),
        )
        .innerJoin(apps, eq(apps.id, notificationOutbox.appId))
        .innerJoin(artifacts, eq(artifacts.id, notificationOutbox.artifactId))
        .where(
            and(
                inArray(
                    notificationOutbox.id,
                    rows.map(row => row.id),
                ),
                memberAppAccess(notificationOutbox.memberId, notificationOutbox.appId),
            ),
        );
    const { origin } = context.config.public;
    const deliveries = await Promise.all(
        found.map(async ({ row, subscription, app, artifact }): Promise<PushDelivery> => {
            const reference = { origin, app: app.id, artifact: row.artifactId };
            const sealed =
                subscription.contentKey === null
                    ? null
                    : await sealNotificationDetails(
                          subscription.contentKey,
                          notificationDetails(app.name, artifact),
                          reference,
                          context.random,
                      );
            return {
                id: row.id,
                token: subscription.token,
                environment: subscription.environment,
                topic: subscription.topic,
                payload: {
                    aps: {
                        alert: {
                            title: "New build",
                            body: "A new build is available. Open pkg to see it.",
                        },
                        sound: "default",
                        ...(sealed === null ? {} : { "mutable-content": 1 }),
                    },
                    pkg: { ...reference, ...(sealed === null ? {} : { sealed }) },
                },
            };
        }),
    );
    return new Map(deliveries.map(delivery => [delivery.id, delivery]));
}

async function send(
    context: ServerContext,
    deliveries: readonly PushDelivery[],
): Promise<Outcome[]> {
    if (deliveries.length === 0) return [];
    if (!context.notifications) {
        return deliveries.map(delivery => ({
            id: delivery.id,
            outcome: "permanent",
            reason: "APNs is not configured.",
        }));
    }
    let results: readonly PushDeliveryResult[];
    try {
        results = await context.notifications.send(deliveries);
    } catch (error) {
        const reason = `The APNs sender could not be reached: ${error instanceof Error ? error.message : String(error)}`;
        return deliveries.map(delivery => ({ id: delivery.id, outcome: "retryable", reason }));
    }
    const byId = new Map(results.map(result => [result.id, result]));
    return deliveries.map(
        delivery =>
            byId.get(delivery.id) ?? {
                id: delivery.id,
                outcome: "retryable",
                reason: "The sender reported no result.",
            },
    );
}

function applyOutcome(
    context: ServerContext,
    owner: string,
    claimed: readonly OutboxRow[],
    outcome: Outcome,
): AtomicStatement[] {
    const { db } = context.persistence;
    const { limits } = context.config;
    const now = context.clock.now();
    const row = claimed.find(candidate => candidate.id === outcome.id);
    if (!row) return [];
    const held = and(eq(notificationOutbox.id, row.id), eq(notificationOutbox.leaseOwner, owner));
    const finish = (
        state: OutboxRow["state"],
        lastError: string | null,
        attempts = row.attempts + 1,
    ) =>
        db
            .update(notificationOutbox)
            .set({ state, attempts, lastError, leaseOwner: null, leaseUntil: null, updatedAt: now })
            .where(held);
    switch (outcome.outcome) {
        case "accepted":
            return [finish("delivered", null)];
        case "cancelled":
            return [finish("cancelled", outcome.reason, row.attempts)];
        case "permanent":
            return [finish("failed", outcome.reason)];
        case "token-invalid":
            return [
                finish("token-invalidated", outcome.reason),
                db.delete(pushSubscriptions).where(eq(pushSubscriptions.id, row.subscriptionId)),
            ];
        case "retryable": {
            const attempts = row.attempts + 1;
            if (attempts >= limits.notificationMaxAttempts) {
                return [finish("failed", `Gave up after ${attempts} attempts: ${outcome.reason}`)];
            }
            const delay = retryDelayMs(
                attempts,
                limits.notificationRetryBaseMs,
                limits.notificationRetryMaxMs,
                outcome.retryAfterSeconds,
            );
            return [
                db
                    .update(notificationOutbox)
                    .set({
                        attempts,
                        lastError: outcome.reason,
                        nextAttemptAt: new Date(now.getTime() + delay),
                        leaseOwner: null,
                        leaseUntil: null,
                        updatedAt: now,
                    })
                    .where(held),
            ];
        }
    }
}

function summarize(outcomes: readonly Outcome[]): DrainSummary {
    const count = (outcome: Outcome["outcome"]) =>
        outcomes.filter(candidate => candidate.outcome === outcome).length;
    return {
        claimed: outcomes.length,
        accepted: count("accepted"),
        retrying: count("retryable"),
        tokenInvalidated: count("token-invalid"),
        failed: count("permanent"),
        cancelled: count("cancelled"),
    };
}
