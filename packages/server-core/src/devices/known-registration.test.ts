import { describe, expect, it } from "vitest";

import { testContext, type TestContext } from "../../test/context";
import { enrollmentChallenge } from "../../test/devices";
import { seedDevice, seedWebhookEndpoint } from "../../test/enrolled-devices";
import { seedMember } from "../../test/members";
import { asPublisher, publishFixture } from "../../test/publishing";
import { devices } from "../db/provisioning";
import { webhookDeliveries } from "../db/webhooks";
import { drainDeviceRegistrations } from "../provisioning/registration";
import { buildDeviceResponse } from "../testing/fixtures/device-response";
import { recordDevice } from "./administration";
import { submitDeviceEnrollmentResponse } from "./submission";

const UDID = "00008110-000A1B2C3D4E5F6A";
const OTHER = "00008110-00000000000000FF";

/**
 * A server whose Apple team has the UDID enabled from a device enrolled earlier and since removed,
 * and whose pkg-team build Boxie does not cover it.
 */
async function knownToApple() {
    const context = await testContext({ uploadPartBytes: 4096 });
    const admin = await seedMember(context, "ada@example.com", "administrator", "Ada");
    const sam = await seedMember(context, "sam@example.com", "member", "Sam");
    const kim = await seedMember(context, "kim@example.com", "member", "Kim");
    await seedWebhookEndpoint(context, ["device.enrolled", "device.enabled", "reprovision.needed"]);
    const boxie = await publishFixture(context, asPublisher(admin), {
        teamId: "PKGTEAM123",
        devices: [OTHER],
    });
    await seedDevice(context, kim, {
        udid: UDID,
        state: "enabled",
        appleId: "DEV1",
        removed: true,
    });
    return { context, admin, sam, boxie };
}

interface RecordedEvent {
    readonly event: string;
    readonly data: unknown;
}

async function events(context: TestContext): Promise<RecordedEvent[]> {
    const rows = await context.persistence.db.select().from(webhookDeliveries);
    return rows.map(({ event, data }) => ({ event, data }));
}

async function newDeviceId(context: TestContext) {
    const rows = await context.persistence.db.select().from(devices);
    const active = rows.find(row => row.removedAt === null && row.udid === UDID);
    if (!active) throw new Error("No active device");
    return active.id;
}

function expectEnablement(found: readonly RecordedEvent[], deviceId: string, appId: string) {
    const enabled = found.filter(({ event }) => event === "device.enabled");
    const needed = found.filter(({ event }) => event === "reprovision.needed");
    expect(enabled).toEqual([
        { event: "device.enabled", data: { device: expect.objectContaining({ id: deviceId }) } },
    ]);
    expect(needed).toEqual([
        {
            event: "reprovision.needed",
            data: {
                device: expect.objectContaining({ id: deviceId }),
                apps: [expect.objectContaining({ appId, name: "Boxie" })],
            },
        },
    ]);
}

describe("a device enrolled with a UDID Apple already enabled", () => {
    it("queues device.enabled and reprovision.needed and emails administrators when its member enrolls it", async () => {
        const { context, sam, boxie } = await knownToApple();
        const { challenge } = await enrollmentChallenge(context, sam);

        const result = await submitDeviceEnrollmentResponse(
            context,
            buildDeviceResponse({ udid: UDID, challenge }),
        );

        expect(result.outcome).toBe("received");
        expectEnablement(await events(context), await newDeviceId(context), boxie.app.id);
        expect(context.email.sent.map(message => message.to)).toEqual(["ada@example.com"]);
        expect(context.email.sent[0]?.text).toContain("Boxie");
        expect(await drainDeviceRegistrations(context)).toMatchObject({ claimed: 0 });
    });

    it("queues device.enabled and reprovision.needed and emails administrators when an administrator records it", async () => {
        const { context, admin, sam, boxie } = await knownToApple();

        const device = await recordDevice(context, admin, {
            email: sam.email,
            udid: UDID,
            label: "Sam's iPhone",
        });

        expectEnablement(await events(context), device.id, boxie.app.id);
        expect(context.email.sent.map(message => message.to)).toEqual(["ada@example.com"]);
    });

    it("announces the enablement once, not again when the member enrolls the same device again", async () => {
        const { context, sam } = await knownToApple();
        for (let enrollment = 0; enrollment < 2; enrollment++) {
            const { challenge } = await enrollmentChallenge(context, sam);
            await submitDeviceEnrollmentResponse(
                context,
                buildDeviceResponse({ udid: UDID, challenge }),
            );
        }

        const enabled = (await events(context)).filter(({ event }) => event === "device.enabled");
        expect(enabled).toHaveLength(1);
        expect(context.email.sent).toHaveLength(1);
    });

    it("announces nothing on a server without an App Store Connect key", async () => {
        const { context, admin, sam } = await knownToApple();

        await recordDevice({ ...context, apple: null }, admin, {
            email: sam.email,
            udid: UDID,
            label: "Sam's iPhone",
        });

        expect((await events(context)).map(({ event }) => event)).toEqual(["device.enrolled"]);
        expect(context.email.sent).toEqual([]);
    });
});
