import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";

import { type TestContext, testContext } from "../../test/context";
import {
    enrollmentChallenge,
    listenForEnrolledDevices,
    nextUdid,
    seedDevice,
    writersMeeting,
} from "../../test/devices";
import { seedMember } from "../../test/members";
import { allowList } from "../db/membership";
import { appleDevices, deviceEnrollments, devices } from "../db/provisioning";
import { webhookDeliveries } from "../db/webhooks";
import { buildDeviceResponse } from "../testing/fixtures/device-response";
import { binaryPlist, xmlPlist } from "../testing/fixtures/plist";
import { submitDeviceEnrollmentResponse } from "./submission";

const minute = 60_000;

async function activeDevices(context: TestContext) {
    const rows = await context.persistence.db.select().from(devices);
    return rows.filter(row => row.removedAt === null);
}

describe("submitDeviceEnrollmentResponse", () => {
    it("records the device, completes the enrollment and queues its registration and event", async () => {
        const context = await testContext();
        const { db } = context.persistence;
        const now = context.clock.now();
        await listenForEnrolledDevices(context);
        const sam = await seedMember(context, "sam@example.com", "member", "Sam Doe");
        const { id, challenge } = await enrollmentChallenge(context, sam, "settings");
        const udid = nextUdid();

        const result = await submitDeviceEnrollmentResponse(
            context,
            buildDeviceResponse({ udid: udid.toLowerCase(), challenge }),
        );

        expect(result).toEqual({ outcome: "received", returnTo: "settings" });
        const [device] = await db.select().from(devices);
        expect(device).toMatchObject({
            memberId: sam.memberId,
            udid,
            label: "Sam's iPhone",
            name: "Sam's iPhone",
            model: "iPhone17,1",
            osBuild: "24A335",
            enrolledAt: now,
            removedAt: null,
        });
        const [completed] = await db
            .select()
            .from(deviceEnrollments)
            .where(eq(deviceEnrollments.id, id));
        expect(completed).toMatchObject({ completedAt: now, deviceId: device?.id });
        const [registration] = await db.select().from(appleDevices);
        expect(registration).toMatchObject({
            udid,
            state: "pending",
            attempts: 0,
            nextAttemptAt: now,
        });
        const [delivery] = await db.select().from(webhookDeliveries);
        expect(delivery).toMatchObject({
            event: "device.enrolled",
            data: {
                device: {
                    id: device?.id,
                    label: "Sam's iPhone",
                    model: "iPhone17,1",
                    member: { memberId: sam.memberId, name: "Sam Doe", email: "sam@example.com" },
                },
            },
        });
    });

    it("accepts a bare property list, XML or binary", async () => {
        const context = await testContext();
        const sam = await seedMember(context, "sam@example.com");
        for (const encode of [xmlPlist, binaryPlist]) {
            const { challenge } = await enrollmentChallenge(context, sam);
            const body = encode({ UDID: nextUdid(), CHALLENGE: challenge, PRODUCT: "iPad16,3" });
            expect((await submitDeviceEnrollmentResponse(context, body)).outcome).toBe("received");
        }
        expect((await activeDevices(context)).map(device => device.label)).toEqual([
            "iPad16,3",
            "iPad16,3",
        ]);
    });

    it("completes an enrollment once, even when answers arrive at the same time", async () => {
        const context = await testContext();
        const sam = await seedMember(context, "sam@example.com");
        const { challenge } = await enrollmentChallenge(context, sam, "settings");
        const body = buildDeviceResponse({ udid: nextUdid(), challenge });
        const another = buildDeviceResponse({ udid: nextUdid(), challenge });
        const racing = writersMeeting(context, 2);

        const results = await Promise.all([
            submitDeviceEnrollmentResponse(racing, body),
            submitDeviceEnrollmentResponse(racing, another),
        ]);

        expect(results.map(result => result.outcome).sort()).toEqual(["received", "used"]);
        expect(results.every(result => result.returnTo === "settings")).toBe(true);
        const replay = await submitDeviceEnrollmentResponse(context, body);
        expect(replay).toEqual({ outcome: "used", returnTo: "settings" });
        expect(await activeDevices(context)).toHaveLength(1);
    });

    it("refuses an expired enrollment", async () => {
        const context = await testContext();
        const sam = await seedMember(context, "sam@example.com");
        const { challenge } = await enrollmentChallenge(context, sam, "settings");
        context.clock.advance(15 * minute);

        const result = await submitDeviceEnrollmentResponse(
            context,
            buildDeviceResponse({ udid: nextUdid(), challenge }),
        );

        expect(result).toEqual({ outcome: "expired", returnTo: "settings" });
        expect(await activeDevices(context)).toHaveLength(0);
    });

    it("sends an unknown challenge to the home page", async () => {
        const context = await testContext();
        const result = await submitDeviceEnrollmentResponse(
            context,
            buildDeviceResponse({ udid: nextUdid(), challenge: "not-a-challenge" }),
        );
        expect(result).toEqual({ outcome: "unknown", returnTo: "home" });
    });

    it("never moves a device actively enrolled to another member", async () => {
        const context = await testContext();
        const sam = await seedMember(context, "sam@example.com");
        const kim = await seedMember(context, "kim@example.com");
        const kims = await seedDevice(context, kim);
        const { challenge } = await enrollmentChallenge(context, sam);

        const result = await submitDeviceEnrollmentResponse(
            context,
            buildDeviceResponse({ udid: kims.udid, challenge }),
        );

        expect(result.outcome).toBe("taken");
        expect((await activeDevices(context)).map(device => device.memberId)).toEqual([
            kim.memberId,
        ]);
    });

    it("takes over a device whose member is no longer active", async () => {
        const context = await testContext();
        const sam = await seedMember(context, "sam@example.com");
        const kim = await seedMember(context, "kim@example.com");
        const kims = await seedDevice(context, kim, { state: "enabled" });
        await context.persistence.db
            .update(allowList)
            .set({ state: "disabled" })
            .where(eq(allowList.email, kim.email));
        const { challenge } = await enrollmentChallenge(context, sam);

        const result = await submitDeviceEnrollmentResponse(
            context,
            buildDeviceResponse({ udid: kims.udid, challenge }),
        );

        expect(result.outcome).toBe("received");
        expect((await activeDevices(context)).map(device => device.memberId)).toEqual([
            sam.memberId,
        ]);
        const [registration] = await context.persistence.db.select().from(appleDevices);
        expect(registration?.state).toBe("enabled");
    });

    it("refreshes the same member's device, keeping its label, even at the device limit", async () => {
        const context = await testContext({}, { PKG_SERVER_DEVICE_LIMIT: "1" });
        const sam = await seedMember(context, "sam@example.com");
        const { challenge } = await enrollmentChallenge(context, sam);
        const existing = await seedDevice(context, sam, { label: "Work phone" });
        context.clock.advance(minute);

        const result = await submitDeviceEnrollmentResponse(
            context,
            buildDeviceResponse({
                udid: existing.udid,
                challenge,
                product: "iPhone18,2",
                version: "25A100",
                deviceName: "Sam's renamed iPhone",
            }),
        );

        expect(result.outcome).toBe("received");
        expect(await activeDevices(context)).toEqual([
            expect.objectContaining({
                id: existing.id,
                label: "Work phone",
                name: "Sam's renamed iPhone",
                model: "iPhone18,2",
                osBuild: "25A100",
                updatedAt: context.clock.now(),
            }),
        ]);
    });

    it("refuses a new device beyond the member's limit", async () => {
        const context = await testContext({}, { PKG_SERVER_DEVICE_LIMIT: "1" });
        const sam = await seedMember(context, "sam@example.com");
        const { challenge } = await enrollmentChallenge(context, sam, "settings");
        await seedDevice(context, sam);

        const result = await submitDeviceEnrollmentResponse(
            context,
            buildDeviceResponse({ udid: nextUdid(), challenge }),
        );

        expect(result).toEqual({ outcome: "limit-reached", returnTo: "settings" });
        expect(await activeDevices(context)).toHaveLength(1);
    });

    it("refuses anything but an iPhone, iPad or iPod touch", async () => {
        const context = await testContext();
        const sam = await seedMember(context, "sam@example.com");
        const { challenge } = await enrollmentChallenge(context, sam);

        const result = await submitDeviceEnrollmentResponse(
            context,
            buildDeviceResponse({ udid: nextUdid(), challenge, product: "Watch7,1" }),
        );

        expect(result.outcome).toBe("unsupported");
        expect(await activeDevices(context)).toHaveLength(0);
    });

    it("refuses a body that is not a property list with a valid UDID and a challenge", async () => {
        const context = await testContext();
        const bodies = [
            new TextEncoder().encode("not a property list"),
            xmlPlist({ UDID: nextUdid(), PRODUCT: "iPhone17,1" }),
            xmlPlist({ CHALLENGE: "abc", PRODUCT: "iPhone17,1" }),
            buildDeviceResponse({ udid: "not-a-udid", challenge: "abc" }),
            xmlPlist(["UDID", "CHALLENGE"]),
        ];
        for (const body of bodies) {
            await expect(submitDeviceEnrollmentResponse(context, body)).rejects.toMatchObject({
                code: "enrollment.malformed",
            });
        }
    });
});
