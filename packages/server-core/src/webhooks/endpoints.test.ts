import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";

import { testContext, type TestContext } from "../../test/context";
import { seedMember } from "../../test/members";
import type { ActiveMember } from "../context";
import { webhookDeliveries, webhookEndpoints } from "../db/webhooks";
import {
    deleteWebhookEndpoint,
    rotateWebhookSecret,
    updateWebhookEndpoint,
} from "./endpoint-changes";
import { createWebhookEndpoint, listWebhookEndpoints } from "./endpoints";
import { webhookEventStatement } from "./events";
import { openWebhookSecret } from "./secrets";

const hook = { url: "https://hooks.example.com/pkg", events: ["reprovision.needed"] };

async function administered(limits = {}) {
    const context = await testContext(limits);
    const admin = await seedMember(context, "admin@example.com", "administrator");
    return { context, admin };
}

async function queueEvent(context: TestContext, key: string) {
    await context.persistence.atomic([
        webhookEventStatement(context, { key, type: "reprovision.needed", data: { apps: [] } }),
    ]);
}

const deliveries = (context: TestContext) =>
    context.persistence.db.select().from(webhookDeliveries);

describe("webhook endpoints", () => {
    it("issues a pkgw_ secret shown once and keeps it only encrypted", async () => {
        const { context, admin } = await administered();
        const issued = await createWebhookEndpoint(context, admin, {
            ...hook,
            description: " Mac mini ",
        });

        expect(issued.secret).toMatch(/^pkgw_[A-Za-z0-9_-]{43}$/);
        expect(issued.endpoint).toEqual({
            id: expect.stringMatching(/^whk_/),
            url: hook.url,
            events: ["reprovision.needed"],
            description: "Mac mini",
            enabled: true,
            secretPrefix: issued.secret.slice(0, 12),
            createdAt: context.clock.now(),
            updatedAt: context.clock.now(),
        });
        const listed = await listWebhookEndpoints(context, admin, {});
        expect(listed).toEqual({ items: [issued.endpoint], nextCursor: null });
        const rows = await context.persistence.db.select().from(webhookEndpoints);
        expect(JSON.stringify(rows)).not.toContain(issued.secret.slice(12));
        const [row] = rows;
        expect(
            await openWebhookSecret(
                context.config.private.authSecret,
                issued.endpoint.id,
                row?.secretCiphertext ?? "",
            ),
        ).toBe(issued.secret);
    });

    it("lists endpoints oldest first, a page at a time", async () => {
        const { context, admin } = await administered();
        const first = await createWebhookEndpoint(context, admin, hook);
        context.clock.advance(1000);
        const second = await createWebhookEndpoint(context, admin, hook);

        const page = await listWebhookEndpoints(context, admin, { limit: 1 });
        expect(page.items).toEqual([first.endpoint]);
        const next = await listWebhookEndpoints(context, admin, {
            limit: 1,
            cursor: page.nextCursor ?? "",
        });
        expect(next).toEqual({ items: [second.endpoint], nextCursor: null });
    });

    it("refuses URLs and events deliveries cannot use, and more endpoints than the limit", async () => {
        const { context, admin } = await administered({ webhookEndpointLimit: 1 });
        await expect(
            createWebhookEndpoint(context, admin, { ...hook, url: "http://hooks.example.com" }),
        ).rejects.toMatchObject({ code: "webhook.invalid-url" });
        await expect(
            createWebhookEndpoint(context, admin, { ...hook, events: ["webhook.test"] }),
        ).rejects.toMatchObject({ code: "webhook.invalid-events" });

        await createWebhookEndpoint(context, admin, hook);
        await expect(createWebhookEndpoint(context, admin, hook)).rejects.toMatchObject({
            code: "webhook.limit-reached",
        });
    });

    it("changes only the fields a patch names", async () => {
        const { context, admin } = await administered();
        const { endpoint } = await createWebhookEndpoint(context, admin, {
            ...hook,
            description: "Mac mini",
        });
        context.clock.advance(1000);

        const changed = await updateWebhookEndpoint(context, admin, endpoint.id, {
            url: "http://127.0.0.1:8787/hook",
            events: ["device.enrolled", "device.enabled"],
        });
        expect(changed).toEqual({
            ...endpoint,
            url: "http://127.0.0.1:8787/hook",
            events: ["device.enrolled", "device.enabled"],
            updatedAt: context.clock.now(),
        });
        const cleared = await updateWebhookEndpoint(context, admin, endpoint.id, {
            description: null,
        });
        expect(cleared).toEqual({ ...changed, description: null });
        await expect(
            updateWebhookEndpoint(context, admin, endpoint.id, { url: "https://u:p@example.com" }),
        ).rejects.toMatchObject({ code: "webhook.invalid-url" });
        await expect(
            updateWebhookEndpoint(context, admin, endpoint.id, { events: [] }),
        ).rejects.toMatchObject({ code: "webhook.invalid-events" });
        await expect(
            updateWebhookEndpoint(context, admin, "whk_missing", { enabled: false }),
        ).rejects.toMatchObject({ code: "webhook.not-found" });
    });

    it("cancels an endpoint's queued deliveries when it is disabled, and queues none after", async () => {
        const { context, admin } = await administered();
        const { endpoint } = await createWebhookEndpoint(context, admin, hook);
        await queueEvent(context, "reprovision.needed:dev_1");
        await context.persistence.db
            .update(webhookDeliveries)
            .set({ state: "failed" })
            .where(eq(webhookDeliveries.endpointId, endpoint.id));
        await queueEvent(context, "reprovision.needed:dev_2");

        const disabled = await updateWebhookEndpoint(context, admin, endpoint.id, {
            enabled: false,
        });
        expect(disabled.enabled).toBe(false);
        expect((await deliveries(context)).map(row => row.state).sort()).toEqual([
            "cancelled",
            "failed",
        ]);
        await queueEvent(context, "reprovision.needed:dev_3");
        expect(await deliveries(context)).toHaveLength(2);
    });

    it("deletes an endpoint with its deliveries", async () => {
        const { context, admin } = await administered();
        const { endpoint } = await createWebhookEndpoint(context, admin, hook);
        const kept = await createWebhookEndpoint(context, admin, hook);
        await queueEvent(context, "reprovision.needed:dev_1");

        await deleteWebhookEndpoint(context, admin, endpoint.id);

        expect((await listWebhookEndpoints(context, admin, {})).items).toEqual([kept.endpoint]);
        expect((await deliveries(context)).map(row => row.endpointId)).toEqual([kept.endpoint.id]);
        await expect(deleteWebhookEndpoint(context, admin, endpoint.id)).rejects.toMatchObject({
            code: "webhook.not-found",
        });
    });

    it("rotates the secret, showing the new one once", async () => {
        const { context, admin } = await administered();
        const issued = await createWebhookEndpoint(context, admin, hook);
        context.clock.advance(1000);

        const rotated = await rotateWebhookSecret(context, admin, issued.endpoint.id);

        expect(rotated.secret).toMatch(/^pkgw_[A-Za-z0-9_-]{43}$/);
        expect(rotated.secret).not.toBe(issued.secret);
        expect(rotated.endpoint).toEqual({
            ...issued.endpoint,
            secretPrefix: rotated.secret.slice(0, 12),
            updatedAt: context.clock.now(),
        });
        const [row] = await context.persistence.db.select().from(webhookEndpoints);
        expect(
            await openWebhookSecret(
                context.config.private.authSecret,
                issued.endpoint.id,
                row?.secretCiphertext ?? "",
            ),
        ).toBe(rotated.secret);
        await expect(rotateWebhookSecret(context, admin, "whk_missing")).rejects.toMatchObject({
            code: "webhook.not-found",
        });
    });

    it("lets only administrators manage endpoints", async () => {
        const { context, admin } = await administered();
        const { endpoint } = await createWebhookEndpoint(context, admin, hook);
        const member: ActiveMember = await seedMember(context, "member@example.com");
        const forbidden = { code: "auth.forbidden" };

        await expect(listWebhookEndpoints(context, member, {})).rejects.toMatchObject(forbidden);
        await expect(createWebhookEndpoint(context, member, hook)).rejects.toMatchObject(forbidden);
        await expect(
            updateWebhookEndpoint(context, member, endpoint.id, { enabled: false }),
        ).rejects.toMatchObject(forbidden);
        await expect(rotateWebhookSecret(context, member, endpoint.id)).rejects.toMatchObject(
            forbidden,
        );
        await expect(deleteWebhookEndpoint(context, member, endpoint.id)).rejects.toMatchObject(
            forbidden,
        );
    });
});
