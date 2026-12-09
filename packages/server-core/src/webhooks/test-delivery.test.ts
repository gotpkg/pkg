import { createHmac } from "node:crypto";

import { describe, expect, it } from "vitest";

import { testContext } from "../../test/context";
import { seedMember } from "../../test/members";
import { webhookDeliveries } from "../db/webhooks";
import { updateWebhookEndpoint } from "./endpoint-changes";
import { createWebhookEndpoint } from "./endpoints";
import { testWebhookEndpoint } from "./test-delivery";

async function endpoint() {
    const context = await testContext();
    const admin = await seedMember(context, "admin@example.com", "administrator");
    const issued = await createWebhookEndpoint(context, admin, {
        url: "http://localhost:8787/hook",
        events: ["device.enrolled"],
    });
    return { context, admin, issued };
}

describe("testWebhookEndpoint", () => {
    it("sends one signed webhook.test delivery at once and stores nothing", async () => {
        const { context, admin, issued } = await endpoint();

        const result = await testWebhookEndpoint(context, admin, issued.endpoint.id);

        expect(result).toEqual({ delivered: true, status: 204, error: null });
        const [request, ...others] = context.webhooks.requests;
        expect(others).toEqual([]);
        expect(request?.url).toBe("http://localhost:8787/hook");
        expect(JSON.parse(request?.body ?? "")).toEqual({
            id: request?.headers["Pkg-Webhook-Id"],
            type: "webhook.test",
            createdAt: context.clock.now().toISOString(),
            origin: context.config.public.origin,
            data: {},
        });
        expect(request?.headers["Pkg-Webhook-Event"]).toBe("webhook.test");
        const timestamp = request?.headers["Pkg-Webhook-Timestamp"];
        expect(request?.headers["Pkg-Webhook-Signature"]).toBe(
            `sha256=${createHmac("sha256", issued.secret).update(`${timestamp}.${request?.body}`).digest("hex")}`,
        );
        expect(await context.persistence.db.select().from(webhookDeliveries)).toEqual([]);
    });

    it("reports what a disabled endpoint answered, without retrying", async () => {
        const { context, admin, issued } = await endpoint();
        await updateWebhookEndpoint(context, admin, issued.endpoint.id, { enabled: false });
        context.webhooks.respond = () => ({ status: 503 });

        expect(await testWebhookEndpoint(context, admin, issued.endpoint.id)).toEqual({
            delivered: false,
            status: 503,
            error: "The endpoint answered with status 503.",
        });
        context.webhooks.respond = () => ({
            status: null,
            error: "The endpoint could not be reached.",
        });
        expect(await testWebhookEndpoint(context, admin, issued.endpoint.id)).toEqual({
            delivered: false,
            status: null,
            error: "The endpoint could not be reached.",
        });
        expect(context.webhooks.requests).toHaveLength(2);
    });

    it("refuses unknown endpoints and members who are not administrators", async () => {
        const { context, admin, issued } = await endpoint();
        const member = await seedMember(context, "member@example.com");

        await expect(testWebhookEndpoint(context, admin, "whk_missing")).rejects.toMatchObject({
            code: "webhook.not-found",
        });
        await expect(
            testWebhookEndpoint(context, member, issued.endpoint.id),
        ).rejects.toMatchObject({ code: "auth.forbidden" });
        expect(context.webhooks.requests).toEqual([]);
    });
});
