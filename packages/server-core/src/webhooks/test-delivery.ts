import type { ActiveMember, ServerContext } from "../context";
import { requireAdministrator } from "../membership/authorization";
import { newId } from "../tokens";
import { webhookEndpointRow } from "./endpoints";
import { sendWebhook } from "./sending";

/** The outcome of one test delivery, sent at once and never retried. */
export interface WebhookTestResult {
    readonly delivered: boolean;
    readonly status: number | null;
    readonly error: string | null;
}

/** Sends one `webhook.test` delivery, signed like every other, to the endpoint, enabled or not. */
export async function testWebhookEndpoint(
    context: ServerContext,
    actor: ActiveMember,
    webhookId: string,
): Promise<WebhookTestResult> {
    requireAdministrator(actor);
    const endpoint = await webhookEndpointRow(context, webhookId);
    const { delivered, status, error } = await sendWebhook(context, endpoint, {
        id: newId(context.random, "whd"),
        type: "webhook.test",
        createdAt: context.clock.now(),
        data: {},
    });
    return { delivered, status, error };
}
