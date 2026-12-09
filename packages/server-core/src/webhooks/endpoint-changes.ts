import { and, eq } from "drizzle-orm";

import { auditStatement } from "../audit";
import type { ActiveMember, ServerContext } from "../context";
import { webhookDeliveries, webhookEndpoints } from "../db/webhooks";
import { memberActor, requireAdministrator } from "../membership/authorization";
import { commit } from "../persistence/atomic";
import {
    endpointExistsGuard,
    type IssuedWebhookEndpoint,
    presentEndpoint,
    type WebhookEndpoint,
    webhookDescription,
    webhookEndpointRow,
    webhookNotFound,
} from "./endpoints";
import { issueWebhookSecret } from "./secrets";
import { webhookEvents, webhookUrl } from "./validation";

/** A JSON Merge Patch of an endpoint: only the fields present change. */
export interface WebhookEndpointPatch {
    readonly url?: string;
    readonly events?: readonly string[];
    readonly description?: string | null;
    readonly enabled?: boolean;
}

/** Changes an endpoint; disabling it cancels its queued deliveries in the same write. */
export async function updateWebhookEndpoint(
    context: ServerContext,
    actor: ActiveMember,
    webhookId: string,
    patch: WebhookEndpointPatch,
): Promise<WebhookEndpoint> {
    requireAdministrator(actor);
    const changes = {
        ...(patch.url === undefined ? {} : { url: webhookUrl(patch.url) }),
        ...(patch.events === undefined ? {} : { events: webhookEvents(patch.events) }),
        ...(patch.description === undefined
            ? {}
            : { description: webhookDescription(patch.description) }),
        ...(patch.enabled === undefined ? {} : { enabled: patch.enabled }),
    };
    const row = await webhookEndpointRow(context, webhookId);
    const { db } = context.persistence;
    const now = context.clock.now();
    const cancelQueued = db
        .update(webhookDeliveries)
        .set({ state: "cancelled", leaseOwner: null, leaseUntil: null, updatedAt: now })
        .where(
            and(
                eq(webhookDeliveries.endpointId, webhookId),
                eq(webhookDeliveries.state, "pending"),
            ),
        );
    const updated = await commit(context.persistence, [
        endpointExistsGuard(db, webhookId),
        db
            .update(webhookEndpoints)
            .set({ ...changes, updatedAt: now })
            .where(eq(webhookEndpoints.id, webhookId)),
        ...(changes.enabled === false ? [cancelQueued] : []),
        auditStatement(context, {
            action: "webhook-endpoint.updated",
            actor: memberActor(actor),
            subject: webhookId,
            details: changes,
        }),
    ]);
    if (!updated) throw webhookNotFound();
    return presentEndpoint({ ...row, ...changes, updatedAt: now });
}

/** Deletes an endpoint and every delivery to it. */
export async function deleteWebhookEndpoint(
    context: ServerContext,
    actor: ActiveMember,
    webhookId: string,
): Promise<void> {
    requireAdministrator(actor);
    const { db } = context.persistence;
    const deleted = await commit(context.persistence, [
        endpointExistsGuard(db, webhookId),
        db.delete(webhookDeliveries).where(eq(webhookDeliveries.endpointId, webhookId)),
        db.delete(webhookEndpoints).where(eq(webhookEndpoints.id, webhookId)),
        auditStatement(context, {
            action: "webhook-endpoint.deleted",
            actor: memberActor(actor),
            subject: webhookId,
        }),
    ]);
    if (!deleted) throw webhookNotFound();
}

/** Replaces the endpoint's secret for every later attempt, retries of queued deliveries too. */
export async function rotateWebhookSecret(
    context: ServerContext,
    actor: ActiveMember,
    webhookId: string,
): Promise<IssuedWebhookEndpoint> {
    requireAdministrator(actor);
    const row = await webhookEndpointRow(context, webhookId);
    const { secret, ...sealed } = await issueWebhookSecret(
        context.config.private.authSecret,
        context.random,
        webhookId,
    );
    const { db } = context.persistence;
    const updatedAt = context.clock.now();
    const rotated = await commit(context.persistence, [
        endpointExistsGuard(db, webhookId),
        db
            .update(webhookEndpoints)
            .set({ ...sealed, updatedAt })
            .where(eq(webhookEndpoints.id, webhookId)),
        auditStatement(context, {
            action: "webhook-endpoint.secret-rotated",
            actor: memberActor(actor),
            subject: webhookId,
        }),
    ]);
    if (!rotated) throw webhookNotFound();
    return { endpoint: presentEndpoint({ ...row, ...sealed, updatedAt }), secret };
}
