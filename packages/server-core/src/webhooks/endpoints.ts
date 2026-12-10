import { and, asc, eq, gt, or, sql } from "drizzle-orm";

import { auditStatement } from "../audit";
import type { ActiveMember, ServerContext } from "../context";
import { webhookEndpoints, type WebhookEventType } from "../db/webhooks";
import { ServerError } from "../errors";
import { memberActor, requireAdministrator } from "../membership/authorization";
import { cursorKey, type Page, type PageRequest, pageLimit, pageOf } from "../pagination";
import { commit, guard } from "../persistence/atomic";
import type { AtomicStatement, ServerDatabase } from "../ports";
import { newId } from "../tokens";
import { issueWebhookSecret } from "./secrets";
import { webhookEvents, webhookUrl } from "./validation";

/** An endpoint as administrators see it: never its secret, only the secret's prefix. */
export interface WebhookEndpoint {
    readonly id: string;
    readonly url: string;
    readonly events: readonly WebhookEventType[];
    readonly description: string | null;
    readonly enabled: boolean;
    readonly secretPrefix: string;
    readonly createdAt: Date;
    readonly updatedAt: Date;
}

/** An endpoint with its signing secret, which only this answer holds. */
export interface IssuedWebhookEndpoint {
    readonly endpoint: WebhookEndpoint;
    readonly secret: string;
}

export interface NewWebhookEndpoint {
    readonly url: string;
    readonly events: readonly string[];
    readonly description?: string | null;
}

export type WebhookEndpointRow = typeof webhookEndpoints.$inferSelect;

const DESCRIPTION_MAX_LENGTH = 200;

export async function createWebhookEndpoint(
    context: ServerContext,
    actor: ActiveMember,
    input: NewWebhookEndpoint,
): Promise<IssuedWebhookEndpoint> {
    requireAdministrator(actor);
    const url = webhookUrl(input.url);
    const events = webhookEvents(input.events);
    const description = webhookDescription(input.description ?? null);
    const id = newId(context.random, "whk");
    const { secret, ...sealed } = await issueWebhookSecret(
        context.config.private.authSecret,
        context.random,
        id,
    );
    const now = context.clock.now();
    const row = { id, url, events, description, enabled: true, ...sealed, createdAt: now };
    const { db } = context.persistence;
    const limit = context.config.limits.webhookEndpointLimit;
    const created = await commit(context.persistence, [
        guard(db, sql`(select count(*) from ${webhookEndpoints}) < ${limit}`),
        db.insert(webhookEndpoints).values({ ...row, updatedAt: now }),
        auditStatement(context, {
            action: "webhook-endpoint.created",
            actor: memberActor(actor),
            subject: id,
            details: { url, events },
        }),
    ]);
    if (!created) {
        throw new ServerError(
            "webhook.limit-reached",
            `The server allows at most ${limit} webhook endpoints.`,
        );
    }
    return { endpoint: presentEndpoint({ ...row, updatedAt: now }), secret };
}

/** Endpoints, oldest first. */
export async function listWebhookEndpoints(
    context: ServerContext,
    actor: ActiveMember,
    page: PageRequest,
): Promise<Page<WebhookEndpoint>> {
    requireAdministrator(actor);
    const limit = pageLimit(page);
    const after = cursorKey(page, 2);
    const rows = await context.persistence.db
        .select()
        .from(webhookEndpoints)
        .where(
            after
                ? or(
                      gt(webhookEndpoints.createdAt, new Date(Number(after[0]))),
                      and(
                          eq(webhookEndpoints.createdAt, new Date(Number(after[0]))),
                          gt(webhookEndpoints.id, String(after[1])),
                      ),
                  )
                : undefined,
        )
        .orderBy(asc(webhookEndpoints.createdAt), asc(webhookEndpoints.id))
        .limit(limit + 1);
    return pageOf(rows, limit, row => [row.createdAt.getTime(), row.id], presentEndpoint);
}

export function presentEndpoint(row: WebhookEndpointRow): WebhookEndpoint {
    return {
        id: row.id,
        url: row.url,
        events: [...row.events],
        description: row.description,
        enabled: row.enabled,
        secretPrefix: row.secretPrefix,
        createdAt: row.createdAt,
        updatedAt: row.updatedAt,
    };
}

/** The endpoint's row, or `webhook.not-found`. */
export async function webhookEndpointRow(
    context: ServerContext,
    webhookId: string,
): Promise<WebhookEndpointRow> {
    const [row] = await context.persistence.db
        .select()
        .from(webhookEndpoints)
        .where(eq(webhookEndpoints.id, webhookId));
    if (!row) throw webhookNotFound();
    return row;
}

/** A statement that aborts its atomic write once the endpoint no longer exists. */
export function endpointExistsGuard(db: ServerDatabase, webhookId: string): AtomicStatement {
    return guard(
        db,
        sql`exists (select 1 from ${webhookEndpoints} where ${webhookEndpoints.id} = ${webhookId})`,
    );
}

export const webhookNotFound = () =>
    new ServerError("webhook.not-found", "No webhook endpoint has this ID.");

/** The description trimmed, null when blank. */
export function webhookDescription(text: string | null): string | null {
    const description = text?.trim() || null;
    if (description !== null && description.length > DESCRIPTION_MAX_LENGTH) {
        throw new ServerError(
            "request.invalid",
            `A webhook description has at most ${DESCRIPTION_MAX_LENGTH} characters.`,
        );
    }
    return description;
}
