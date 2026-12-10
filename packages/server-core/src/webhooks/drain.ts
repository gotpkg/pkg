import { and, asc, eq, inArray, isNull, lte, or } from "drizzle-orm";

import type { ServerContext } from "../context";
import { webhookDeliveries, webhookEndpoints } from "../db/webhooks";
import { retryDelayMs } from "../notifications/backoff";
import type { AtomicStatement } from "../ports";
import { newId } from "../tokens";
import { sendWebhook, type WebhookAttempt } from "./sending";

export interface WebhookDrainSummary {
    readonly claimed: number;
    readonly delivered: number;
    readonly retrying: number;
    readonly failed: number;
    readonly cancelled: number;
}

type DeliveryRow = typeof webhookDeliveries.$inferSelect;
type DeliveryChanges = Pick<
    DeliveryRow,
    "state" | "attempts" | "lastStatus" | "lastError" | "nextAttemptAt"
>;

/**
 * Posts due deliveries once each, under a lease, so concurrent or restarted runs never send the
 * same delivery at the same time. No answer, 408, 429 and 5xx retry with bounded backoff; any
 * other answer, or a failed last attempt, fails the delivery. Delivery is at least once.
 */
export async function drainWebhookDeliveries(context: ServerContext): Promise<WebhookDrainSummary> {
    const owner = newId(context.random, "drain");
    const claimed = await claim(context, owner);
    const settled = await Promise.all(
        claimed.map(async ({ delivery, endpoint }) => {
            const attempt = endpoint.enabled
                ? await sendWebhook(context, endpoint, {
                      id: delivery.id,
                      type: delivery.event,
                      createdAt: delivery.createdAt,
                      data: delivery.data,
                  })
                : null;
            return { id: delivery.id, changes: changesAfter(context, delivery, attempt) };
        }),
    );
    if (settled.length > 0) {
        await context.persistence.atomic(
            settled.map(({ id, changes }) => release(context, owner, id, changes)),
        );
    }
    const count = (state: DeliveryRow["state"]) =>
        settled.filter(({ changes }) => changes.state === state).length;
    return {
        claimed: settled.length,
        delivered: count("delivered"),
        retrying: count("pending"),
        failed: count("failed"),
        cancelled: count("cancelled"),
    };
}

async function claim(context: ServerContext, owner: string) {
    const { db } = context.persistence;
    const { limits } = context.config;
    const now = context.clock.now();
    const due = and(
        eq(webhookDeliveries.state, "pending"),
        lte(webhookDeliveries.nextAttemptAt, now),
        or(isNull(webhookDeliveries.leaseUntil), lte(webhookDeliveries.leaseUntil, now)),
    );
    const candidates = db
        .select({ id: webhookDeliveries.id })
        .from(webhookDeliveries)
        .where(due)
        .orderBy(asc(webhookDeliveries.nextAttemptAt))
        .limit(limits.webhookBatchSize);
    // One statement takes the lease, so two runs never claim the same delivery.
    await db
        .update(webhookDeliveries)
        .set({ leaseOwner: owner, leaseUntil: new Date(now.getTime() + limits.webhookLeaseMs) })
        .where(and(inArray(webhookDeliveries.id, candidates), due));
    return db
        .select({ delivery: webhookDeliveries, endpoint: webhookEndpoints })
        .from(webhookDeliveries)
        .innerJoin(webhookEndpoints, eq(webhookEndpoints.id, webhookDeliveries.endpointId))
        .where(eq(webhookDeliveries.leaseOwner, owner));
}

/** The delivery after this attempt, or after finding its endpoint disabled when there was none. */
function changesAfter(
    context: ServerContext,
    delivery: DeliveryRow,
    attempt: WebhookAttempt | null,
): DeliveryChanges {
    if (attempt === null) {
        return { ...delivery, state: "cancelled", lastError: "The endpoint is disabled." };
    }
    const { limits } = context.config;
    const attempts = delivery.attempts + 1;
    const changes = { ...delivery, attempts, lastStatus: attempt.status, lastError: attempt.error };
    if (attempt.delivered) return { ...changes, state: "delivered" };
    if (!attempt.retryable) return { ...changes, state: "failed" };
    if (attempts >= limits.webhookMaxAttempts) {
        const lastError = `Gave up after ${attempts} attempts: ${attempt.error}`;
        return { ...changes, state: "failed", lastError };
    }
    const delay = retryDelayMs(attempts, limits.webhookRetryBaseMs, limits.webhookRetryMaxMs);
    return { ...changes, nextAttemptAt: new Date(context.clock.now().getTime() + delay) };
}

/** Records the outcome and ends the lease, unless another write took the delivery meanwhile. */
function release(
    context: ServerContext,
    owner: string,
    id: string,
    changes: DeliveryChanges,
): AtomicStatement {
    return context.persistence.db
        .update(webhookDeliveries)
        .set({
            state: changes.state,
            attempts: changes.attempts,
            lastStatus: changes.lastStatus,
            lastError: changes.lastError,
            nextAttemptAt: changes.nextAttemptAt,
            leaseOwner: null,
            leaseUntil: null,
            updatedAt: context.clock.now(),
        })
        .where(and(eq(webhookDeliveries.id, id), eq(webhookDeliveries.leaseOwner, owner)));
}
