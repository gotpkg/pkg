import { createHmac } from "node:crypto";

import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";

import { testContext, type TestContext } from "../../test/context";
import { seedMember } from "../../test/members";
import type { ServerLimits } from "../config/config";
import { webhookDeliveries, webhookEndpoints } from "../db/webhooks";
import type { WebhookRequest, WebhookResponse } from "../ports";
import { drainWebhookDeliveries, type WebhookDrainSummary } from "./drain";
import { rotateWebhookSecret } from "./endpoint-changes";
import { createWebhookEndpoint } from "./endpoints";
import { webhookEventStatement } from "./events";

const second = 1000;
const event = {
    key: "reprovision.needed:dev_1",
    type: "reprovision.needed" as const,
    data: { apps: [{ appId: "app_1" }] },
};

async function queued(limits: Partial<ServerLimits> = {}) {
    const context = await testContext({
        webhookMaxAttempts: 3,
        webhookRetryBaseMs: second,
        webhookRetryMaxMs: 4 * second,
        ...limits,
    });
    const admin = await seedMember(context, "admin@example.com", "administrator");
    const issued = await createWebhookEndpoint(context, admin, {
        url: "https://hooks.example.com/pkg",
        events: ["reprovision.needed"],
    });
    await context.persistence.atomic([webhookEventStatement(context, event)]);
    return { context, admin, issued };
}

async function onlyDelivery(context: TestContext) {
    const [row, ...others] = await context.persistence.db.select().from(webhookDeliveries);
    if (!row || others.length > 0) throw new Error("Expected exactly one delivery.");
    return row;
}

/** The receiver's check: its own HMAC-SHA256 of the timestamp, a period and the raw body. */
function signatureFor(secret: string, request: WebhookRequest): string {
    const timestamp = request.headers["Pkg-Webhook-Timestamp"];
    return `sha256=${createHmac("sha256", secret).update(`${timestamp}.${request.body}`).digest("hex")}`;
}

function answering(context: TestContext, response: WebhookResponse) {
    context.webhooks.respond = () => response;
}

describe("drainWebhookDeliveries", () => {
    it("posts each due delivery once, signed so the receiver's own HMAC matches", async () => {
        const { context, issued } = await queued();
        const row = await onlyDelivery(context);
        context.clock.advance(90 * second);

        const summary = await drainWebhookDeliveries(context);

        expect(summary).toEqual({ claimed: 1, delivered: 1, retrying: 0, failed: 0, cancelled: 0 });
        const [request, ...others] = context.webhooks.requests;
        expect(others).toEqual([]);
        expect(request).toMatchObject({
            url: "https://hooks.example.com/pkg",
            timeoutMs: context.config.limits.webhookTimeoutMs,
            headers: {
                "Content-Type": "application/json",
                "User-Agent": "pkg-server",
                "Pkg-Webhook-Id": row.id,
                "Pkg-Webhook-Event": "reprovision.needed",
                "Pkg-Webhook-Timestamp": String(Math.floor(context.clock.now().getTime() / 1000)),
            },
        });
        expect(JSON.parse(request?.body ?? "")).toEqual({
            id: row.id,
            type: "reprovision.needed",
            createdAt: row.createdAt.toISOString(),
            origin: context.config.public.origin,
            data: event.data,
        });
        expect(request?.headers["Pkg-Webhook-Signature"]).toBe(
            signatureFor(issued.secret, request as WebhookRequest),
        );
        expect(await onlyDelivery(context)).toMatchObject({
            state: "delivered",
            attempts: 1,
            lastStatus: 204,
            lastError: null,
            leaseOwner: null,
        });
        await drainWebhookDeliveries(context);
        expect(context.webhooks.requests).toHaveLength(1);
    });

    it.each<[string, WebhookResponse]>([
        ["no answer", { status: null, error: "The endpoint could not be reached." }],
        ["408", { status: 408 }],
        ["429", { status: 429 }],
        ["500", { status: 500 }],
        ["503", { status: 503 }],
    ])("retries %s with backoff until the last attempt, then fails", async (_, response) => {
        const { context } = await queued();
        answering(context, response);

        await drainWebhookDeliveries(context);
        expect(await onlyDelivery(context)).toMatchObject({
            state: "pending",
            attempts: 1,
            lastStatus: response.status,
            nextAttemptAt: new Date(context.clock.now().getTime() + second),
        });
        await drainWebhookDeliveries(context);
        expect(context.webhooks.requests).toHaveLength(1);

        context.clock.advance(second);
        await drainWebhookDeliveries(context);
        expect(await onlyDelivery(context)).toMatchObject({
            attempts: 2,
            nextAttemptAt: new Date(context.clock.now().getTime() + 2 * second),
        });
        context.clock.advance(2 * second);
        const last = await drainWebhookDeliveries(context);

        expect(last).toMatchObject({ claimed: 1, failed: 1 });
        const failed = await onlyDelivery(context);
        expect(failed).toMatchObject({ state: "failed", attempts: 3, lastStatus: response.status });
        expect(failed.lastError).toMatch(/^Gave up after 3 attempts: /);
        context.clock.advance(60 * second);
        await drainWebhookDeliveries(context);
        expect(context.webhooks.requests).toHaveLength(3);
    });

    it.each([301, 400, 401, 404, 410])("fails at once on a %i answer", async status => {
        const { context } = await queued();
        answering(context, { status });

        const summary = await drainWebhookDeliveries(context);

        expect(summary).toMatchObject({ claimed: 1, failed: 1 });
        expect(await onlyDelivery(context)).toMatchObject({
            state: "failed",
            attempts: 1,
            lastStatus: status,
            lastError: `The endpoint answered with status ${status}.`,
        });
    });

    it("signs retries with the rotated secret and sends the same delivery and body", async () => {
        const { context, admin, issued } = await queued();
        answering(context, { status: 503 });
        await drainWebhookDeliveries(context);
        const rotated = await rotateWebhookSecret(context, admin, issued.endpoint.id);
        answering(context, { status: 200 });
        context.clock.advance(second);

        await drainWebhookDeliveries(context);

        const [first, retry] = context.webhooks.requests as [WebhookRequest, WebhookRequest];
        expect(retry.headers["Pkg-Webhook-Id"]).toBe(first.headers["Pkg-Webhook-Id"]);
        expect(retry.body).toBe(first.body);
        expect(retry.headers["Pkg-Webhook-Signature"]).toBe(signatureFor(rotated.secret, retry));
        expect(retry.headers["Pkg-Webhook-Signature"]).not.toBe(signatureFor(issued.secret, retry));
    });

    it("never lets a second run send a delivery the first one holds", async () => {
        const { context } = await queued();
        let concurrent: WebhookDrainSummary | undefined;
        const holding = {
            ...context,
            webhooks: {
                async post(request: WebhookRequest): Promise<WebhookResponse> {
                    context.webhooks.requests.push(request);
                    concurrent = await drainWebhookDeliveries(context);
                    return { status: 204 };
                },
            },
        };

        await drainWebhookDeliveries(holding);

        expect(concurrent).toMatchObject({ claimed: 0 });
        expect(context.webhooks.requests).toHaveLength(1);
        expect(await onlyDelivery(context)).toMatchObject({ state: "delivered", attempts: 1 });
    });

    it("sends again once a run's lease ran out without an outcome", async () => {
        const { context } = await queued();
        const crashed = {
            ...context,
            webhooks: {
                async post(): Promise<WebhookResponse> {
                    throw new Error("The run stopped.");
                },
            },
        };
        await expect(drainWebhookDeliveries(crashed)).rejects.toThrow("The run stopped.");

        await drainWebhookDeliveries(context);
        expect(context.webhooks.requests).toHaveLength(0);
        context.clock.advance(context.config.limits.webhookLeaseMs);
        await drainWebhookDeliveries(context);
        expect(context.webhooks.requests).toHaveLength(1);
    });

    it("cancels a due delivery whose endpoint is disabled, without sending it", async () => {
        const { context, issued } = await queued();
        await context.persistence.db
            .update(webhookEndpoints)
            .set({ enabled: false })
            .where(eq(webhookEndpoints.id, issued.endpoint.id));

        const summary = await drainWebhookDeliveries(context);

        expect(summary).toMatchObject({ claimed: 1, cancelled: 1 });
        expect(context.webhooks.requests).toEqual([]);
        expect(await onlyDelivery(context)).toMatchObject({ state: "cancelled", attempts: 0 });
    });

    it("fails a delivery whose secret the server's auth secret no longer opens", async () => {
        const { context } = await queued();
        const changed = {
            ...context,
            config: {
                ...context.config,
                private: { ...context.config.private, authSecret: "b".repeat(32) },
            },
        };

        await drainWebhookDeliveries(changed);

        expect(context.webhooks.requests).toEqual([]);
        const failed = await onlyDelivery(context);
        expect(failed).toMatchObject({ state: "failed", lastStatus: null });
        expect(failed.lastError).toMatch(/rotate/);
    });

    it("sends at most a batch per run", async () => {
        const { context } = await queued({ webhookBatchSize: 1 });
        await context.persistence.atomic([
            webhookEventStatement(context, { ...event, key: "reprovision.needed:dev_2" }),
        ]);

        expect(await drainWebhookDeliveries(context)).toMatchObject({ claimed: 1 });
        expect(await drainWebhookDeliveries(context)).toMatchObject({ claimed: 1 });
        expect(context.webhooks.requests).toHaveLength(2);
    });
});
