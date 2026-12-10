import { describe, expect, it } from "vitest";

import { testContext } from "../../test/context";
import { webhookDeliveries, webhookEndpoints } from "../db/webhooks";
import { webhookEventStatement } from "./events";

describe("webhookEventStatement", () => {
    it("queues one delivery per enabled endpoint that receives the event, once per event key", async () => {
        const context = await testContext();
        const { db } = context.persistence;
        const now = context.clock.now();
        const endpoint = (
            id: string,
            events: ("device.enrolled" | "reprovision.needed")[],
            enabled: boolean,
        ) =>
            db.insert(webhookEndpoints).values({
                id,
                url: `https://${id}.example.com/hook`,
                events,
                description: null,
                enabled,
                secretCiphertext: "x",
                secretPrefix: "pkgw_abc",
                createdAt: now,
                updatedAt: now,
            });
        await context.persistence.atomic([
            endpoint("whk_a", ["reprovision.needed", "device.enrolled"], true),
            endpoint("whk_b", ["device.enrolled"], true),
            endpoint("whk_c", ["reprovision.needed"], false),
        ]);
        const event = {
            key: "reprovision.needed:dev_1",
            type: "reprovision.needed" as const,
            data: { apps: [{ appId: "app_1" }] },
        };

        await context.persistence.atomic([webhookEventStatement(context, event)]);
        await context.persistence.atomic([webhookEventStatement(context, event)]);

        const rows = await db.select().from(webhookDeliveries);
        expect(rows).toHaveLength(1);
        expect(rows[0]).toMatchObject({
            endpointId: "whk_a",
            event: "reprovision.needed",
            data: { apps: [{ appId: "app_1" }] },
            state: "pending",
            attempts: 0,
            nextAttemptAt: now,
        });
        expect(rows[0]?.id).toMatch(/^whd_[0-9a-f]{32}$/);
    });
});
