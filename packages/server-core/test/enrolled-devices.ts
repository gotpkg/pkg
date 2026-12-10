import type { ActiveMember } from "../src/context";
import { appleDevices, devices } from "../src/db/provisioning";
import { webhookEndpoints, type WebhookEventType } from "../src/db/webhooks";
import type { TestContext } from "./context";

let sequence = 0;

export interface SeededDevice {
    readonly udid: string;
    readonly label?: string;
    readonly model?: string | null;
    readonly state?: "pending" | "processing" | "enabled" | "failed";
    readonly appleId?: string | null;
    readonly removed?: boolean;
}

/** A device enrolled to `member` and its registration row, written straight to the database. */
export async function seedDevice(
    context: TestContext,
    member: ActiveMember,
    device: SeededDevice,
): Promise<string> {
    const id = `dev_seed${++sequence}`;
    const now = context.clock.now();
    const { db } = context.persistence;
    await context.persistence.atomic([
        db.insert(devices).values({
            id,
            memberId: member.memberId,
            udid: device.udid,
            label: device.label ?? "iPhone",
            name: null,
            model: device.model === undefined ? "iPhone15,2" : device.model,
            osBuild: null,
            enrolledAt: now,
            updatedAt: now,
            removedAt: device.removed ? now : null,
        }),
        db
            .insert(appleDevices)
            .values({
                udid: device.udid,
                state: device.state ?? "pending",
                appleId: device.appleId ?? null,
                detail: null,
                attempts: 0,
                nextAttemptAt: now,
                enabledAt: device.state === "enabled" ? now : null,
                updatedAt: now,
            })
            .onConflictDoNothing(),
    ]);
    return id;
}

/** An enabled webhook endpoint receiving `events`, so recorded events become deliveries. */
export async function seedWebhookEndpoint(
    context: TestContext,
    events: WebhookEventType[],
): Promise<string> {
    const id = `whk_seed${++sequence}`;
    const now = context.clock.now();
    await context.persistence.db.insert(webhookEndpoints).values({
        id,
        url: `https://${id}.example.com/hook`,
        events,
        description: null,
        enabled: true,
        secretCiphertext: "x",
        secretPrefix: "pkgw_abc",
        createdAt: now,
        updatedAt: now,
    });
    return id;
}
