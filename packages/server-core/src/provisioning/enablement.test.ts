import { eq } from "drizzle-orm";
import { afterEach, describe, expect, it, vi } from "vitest";

import { testContext, type TestContext } from "../../test/context";
import { seedDevice, seedWebhookEndpoint } from "../../test/enrolled-devices";
import { seedMember } from "../../test/members";
import { asPublisher, publishFixture } from "../../test/publishing";
import { appleDevices } from "../db/provisioning";
import { webhookDeliveries } from "../db/webhooks";
import { drainDeviceRegistrations } from "./registration";

const DEVICE = "00008110-000A1B2C3D4E5F6A";
const OTHER_DEVICE = "00008110-00000000000000FF";
const minute = 60 * 1000;

async function registering() {
    const context = await testContext({ uploadPartBytes: 4096 });
    const member = await seedMember(context, "sam@example.com", "member", "Sam Example");
    return { context, member };
}

async function registrationState(context: TestContext) {
    const [row] = await context.persistence.db
        .select({ state: appleDevices.state })
        .from(appleDevices)
        .where(eq(appleDevices.udid, DEVICE));
    return row?.state;
}

afterEach(() => vi.restoreAllMocks());

describe("drainDeviceRegistrations when Apple enables a device", () => {
    async function enabling(coveredDevices: string[]) {
        const { context, member } = await registering();
        const admin = await seedMember(context, "ada@example.com", "administrator", "Ada");
        await seedMember(context, "bo@example.com", "administrator", "Bo");
        const endpoint = await seedWebhookEndpoint(context, [
            "device.enabled",
            "reprovision.needed",
        ]);
        const pkgTeam = { teamId: "PKGTEAM123", devices: coveredDevices };
        const boxie = await publishFixture(context, asPublisher(admin), pkgTeam);
        await publishFixture(context, asPublisher(admin), {
            bundleId: "com.example.other",
            name: "Other",
        });
        const deviceId = await seedDevice(context, member, { udid: DEVICE, label: "Sam's iPhone" });
        return { context, member, endpoint, boxie, deviceId };
    }

    const deliveries = (context: TestContext) =>
        context.persistence.db.select().from(webhookDeliveries);

    it("queues device.enabled and reprovision.needed and emails each active administrator once", async () => {
        const { context, member, endpoint, boxie, deviceId } = await enabling([OTHER_DEVICE]);

        await drainDeviceRegistrations(context);
        context.clock.advance(60 * minute);
        await drainDeviceRegistrations(context);

        const device = {
            id: deviceId,
            label: "Sam's iPhone",
            model: "iPhone15,2",
            member: { memberId: member.memberId, name: "Sam Example", email: "sam@example.com" },
        };
        const apps = [
            {
                appId: boxie.app.id,
                name: "Boxie",
                bundleId: "com.example.boxie",
                artifactId: boxie.artifact.id,
                version: "1.0",
                build: "100",
            },
        ];
        const queued = await deliveries(context);
        expect(queued.map(({ endpointId, event, data }) => ({ endpointId, event, data }))).toEqual(
            expect.arrayContaining([
                { endpointId: endpoint, event: "device.enabled", data: { device } },
                { endpointId: endpoint, event: "reprovision.needed", data: { device, apps } },
            ]),
        );
        expect(queued).toHaveLength(2);
        expect(context.email.sent.map(message => message.to).sort()).toEqual([
            "ada@example.com",
            "bo@example.com",
        ]);
        const [message] = context.email.sent;
        expect(message?.text).toContain("Sam Example");
        expect(message?.text).toContain("Sam's iPhone");
        expect(message?.text).toContain("Boxie 1.0 (100)");
        expect(message?.text).toContain("pkg server resign");
        expect(message?.text).not.toContain("Other");
    });

    it("queues only device.enabled and emails nobody when every current build covers the device", async () => {
        const { context } = await enabling([DEVICE.toLowerCase()]);

        await drainDeviceRegistrations(context);

        expect((await deliveries(context)).map(delivery => delivery.event)).toEqual([
            "device.enabled",
        ]);
        expect(context.email.sent).toEqual([]);
    });

    it("finishes the run and keeps the device enabled when an administrator email fails", async () => {
        const { context } = await enabling([OTHER_DEVICE]);
        context.email.failing = true;
        const logged = vi.spyOn(console, "error").mockImplementation(() => undefined);

        expect(await drainDeviceRegistrations(context)).toMatchObject({ enabled: 1 });

        expect(await registrationState(context)).toBe("enabled");
        expect(logged).toHaveBeenCalledWith(expect.stringContaining("refused the message"));
    });

    it("queues nothing for a device that is still processing", async () => {
        const { context } = await enabling([OTHER_DEVICE]);
        context.apple.registrationStatus = "PROCESSING";

        await drainDeviceRegistrations(context);

        expect(await deliveries(context)).toEqual([]);
        expect(context.email.sent).toEqual([]);
    });
});
