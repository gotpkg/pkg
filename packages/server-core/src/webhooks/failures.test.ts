import { describe, expect, it } from "vitest";

import { testContext } from "../../test/context";
import { seedMember } from "../../test/members";
import { drainWebhookDeliveries } from "./drain";
import { createWebhookEndpoint } from "./endpoints";
import { webhookEventStatement } from "./events";
import { listWebhookFailures } from "./failures";

describe("listWebhookFailures", () => {
    it("lists failed deliveries newest first with their endpoint's URL, a page at a time", async () => {
        const context = await testContext();
        const admin = await seedMember(context, "admin@example.com", "administrator");
        const { endpoint } = await createWebhookEndpoint(context, admin, {
            url: "https://hooks.example.com/pkg",
            events: ["device.enrolled", "device.enabled"],
        });
        context.webhooks.respond = () => ({ status: 410 });
        const fail = async (type: "device.enrolled" | "device.enabled") => {
            await context.persistence.atomic([
                webhookEventStatement(context, { key: `${type}:dev_1`, type, data: {} }),
            ]);
            await drainWebhookDeliveries(context);
            context.clock.advance(1000);
        };
        await fail("device.enrolled");
        const createdAt = context.clock.now();
        await fail("device.enabled");
        await context.persistence.atomic([
            webhookEventStatement(context, {
                key: "device.enabled:dev_2",
                type: "device.enabled",
                data: {},
            }),
        ]);

        const page = await listWebhookFailures(context, admin, { limit: 1 });

        expect(page.items).toEqual([
            {
                id: expect.stringMatching(/^whd_/),
                webhookId: endpoint.id,
                url: "https://hooks.example.com/pkg",
                event: "device.enabled",
                attempts: 1,
                lastStatus: 410,
                lastError: "The endpoint answered with status 410.",
                createdAt,
                updatedAt: createdAt,
            },
        ]);
        const next = await listWebhookFailures(context, admin, {
            limit: 1,
            cursor: page.nextCursor ?? "",
        });
        expect(next.items.map(item => item.event)).toEqual(["device.enrolled"]);
        expect(next.nextCursor).toBeNull();
    });

    it("is only for administrators", async () => {
        const context = await testContext();
        const member = await seedMember(context, "member@example.com");

        await expect(listWebhookFailures(context, member, {})).rejects.toMatchObject({
            code: "auth.forbidden",
        });
    });
});
