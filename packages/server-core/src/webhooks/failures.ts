import { and, desc, eq, lt, or } from "drizzle-orm";

import type { ActiveMember, ServerContext } from "../context";
import { webhookDeliveries, webhookEndpoints } from "../db/webhooks";
import { requireAdministrator } from "../membership/authorization";
import { cursorKey, type Page, type PageRequest, pageLimit, pageOf } from "../pagination";

/** A delivery that stopped: the endpoint refused it, or its retries ran out. */
export interface WebhookFailure {
    readonly id: string;
    readonly webhookId: string;
    readonly url: string;
    readonly event: string;
    readonly attempts: number;
    readonly lastStatus: number | null;
    readonly lastError: string | null;
    readonly createdAt: Date;
    readonly updatedAt: Date;
}

/** Failed deliveries, newest first. */
export async function listWebhookFailures(
    context: ServerContext,
    actor: ActiveMember,
    page: PageRequest,
): Promise<Page<WebhookFailure>> {
    requireAdministrator(actor);
    const limit = pageLimit(page);
    const after = cursorKey(page, 2);
    const before = after
        ? or(
              lt(webhookDeliveries.updatedAt, new Date(Number(after[0]))),
              and(
                  eq(webhookDeliveries.updatedAt, new Date(Number(after[0]))),
                  lt(webhookDeliveries.id, String(after[1])),
              ),
          )
        : undefined;
    const rows = await context.persistence.db
        .select({ delivery: webhookDeliveries, url: webhookEndpoints.url })
        .from(webhookDeliveries)
        .innerJoin(webhookEndpoints, eq(webhookEndpoints.id, webhookDeliveries.endpointId))
        .where(and(eq(webhookDeliveries.state, "failed"), before))
        .orderBy(desc(webhookDeliveries.updatedAt), desc(webhookDeliveries.id))
        .limit(limit + 1);
    return pageOf(
        rows,
        limit,
        ({ delivery }) => [delivery.updatedAt.getTime(), delivery.id],
        ({ delivery, url }) => ({
            id: delivery.id,
            webhookId: delivery.endpointId,
            url,
            event: delivery.event,
            attempts: delivery.attempts,
            lastStatus: delivery.lastStatus,
            lastError: delivery.lastError,
            createdAt: delivery.createdAt,
            updatedAt: delivery.updatedAt,
        }),
    );
}
