import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";

import { testContext } from "../../test/context";
import { listenForEnrolledDevices, nextUdid, seedDevice } from "../../test/devices";
import { seedMember } from "../../test/members";
import { asPublisher, publishFixture } from "../../test/publishing";
import { allowList } from "../db/membership";
import { appleDevices, devices } from "../db/provisioning";
import { webhookDeliveries } from "../db/webhooks";
import { listDevices, recordDevice, retryDeviceRegistration } from "./administration";

const minute = 60_000;

describe("listDevices", () => {
    it("pages through every member's devices, newest enrollment first", async () => {
        const context = await testContext();
        const admin = await seedMember(context, "admin@example.com", "administrator");
        const sam = await seedMember(context, "sam@example.com");
        const seeded = [];
        for (const member of [sam, admin, sam]) {
            seeded.push(await seedDevice(context, member));
            context.clock.advance(minute);
        }

        const first = await listDevices(context, admin, { limit: 2 });
        const second = await listDevices(context, admin, {
            limit: 2,
            cursor: first.nextCursor ?? "",
        });

        expect(first.items.map(device => device.id)).toEqual([seeded[2]?.id, seeded[1]?.id]);
        expect(second.items.map(device => device.id)).toEqual([seeded[0]?.id]);
        expect(second.nextCursor).toBeNull();
        expect(first.items[0]?.member.email).toBe("sam@example.com");
        await expect(listDevices(context, admin, { cursor: "nonsense" })).rejects.toMatchObject({
            code: "pagination.invalid-cursor",
        });
    });

    it("lists only devices missing from a current build when asked for pending ones", async () => {
        const context = await testContext();
        const admin = await seedMember(context, "admin@example.com", "administrator");
        const sam = await seedMember(context, "sam@example.com");
        const missing = await seedDevice(context, sam, { state: "enabled" });
        const covered = await seedDevice(context, sam, { state: "enabled" });
        await seedDevice(context, sam, { state: "processing" });
        await publishFixture(context, asPublisher(admin), {
            teamId: context.config.public.pkgApp.teamId,
            devices: [covered.udid],
        });

        const page = await listDevices(context, admin, { pending: true });

        expect(page.items.map(device => device.id)).toEqual([missing.id]);
        expect(page.items[0]?.missingApps).toEqual([expect.objectContaining({ name: "Boxie" })]);
    });

    it("is for administrators only", async () => {
        const context = await testContext();
        const sam = await seedMember(context, "sam@example.com");
        await expect(listDevices(context, sam, {})).rejects.toMatchObject({
            code: "auth.forbidden",
        });
    });
});

describe("recordDevice", () => {
    it("records a device for an active member beyond their limit, queuing its registration and event", async () => {
        const context = await testContext({}, { PKG_SERVER_DEVICE_LIMIT: "1" });
        const { db } = context.persistence;
        const now = context.clock.now();
        await listenForEnrolledDevices(context);
        const admin = await seedMember(context, "admin@example.com", "administrator");
        const sam = await seedMember(context, "sam@example.com");
        await seedDevice(context, sam);
        const udid = nextUdid();

        const device = await recordDevice(context, admin, {
            email: " Sam@Example.com ",
            udid: udid.toLowerCase(),
            label: " Sam's old iPhone ",
            model: "iPhone14,2",
        });

        expect(device).toMatchObject({
            udid,
            label: "Sam's old iPhone",
            name: null,
            model: "iPhone14,2",
            osBuild: null,
            member: { memberId: sam.memberId, email: "sam@example.com" },
            registration: { state: "pending" },
            missingApps: [],
        });
        const [registration] = await db
            .select()
            .from(appleDevices)
            .where(eq(appleDevices.udid, udid));
        expect(registration).toMatchObject({ state: "pending", attempts: 0, nextAttemptAt: now });
        const [delivery] = await db.select().from(webhookDeliveries);
        expect(delivery).toMatchObject({
            event: "device.enrolled",
            data: { device: { id: device.id, label: "Sam's old iPhone", model: "iPhone14,2" } },
        });
    });

    it("updates the label and model of a device already enrolled to the same member", async () => {
        const context = await testContext();
        const admin = await seedMember(context, "admin@example.com", "administrator");
        const sam = await seedMember(context, "sam@example.com");
        const existing = await seedDevice(context, sam);

        const device = await recordDevice(context, admin, {
            email: sam.email,
            udid: existing.udid,
            label: "Sam's iPhone",
            model: "iPhone17,2",
        });

        expect(device).toMatchObject({
            id: existing.id,
            label: "Sam's iPhone",
            model: "iPhone17,2",
        });
        expect(await context.persistence.db.select().from(devices)).toHaveLength(1);
    });

    it("refuses a device actively enrolled to another member", async () => {
        const context = await testContext();
        const admin = await seedMember(context, "admin@example.com", "administrator");
        const sam = await seedMember(context, "sam@example.com");
        const kim = await seedMember(context, "kim@example.com");
        const kims = await seedDevice(context, kim);

        await expect(
            recordDevice(context, admin, { email: sam.email, udid: kims.udid, label: "Mine" }),
        ).rejects.toMatchObject({ code: "device.taken" });
    });

    it("refuses addresses that are not active members and identifiers that are not UDIDs", async () => {
        const context = await testContext();
        const admin = await seedMember(context, "admin@example.com", "administrator");
        const sam = await seedMember(context, "sam@example.com");
        await context.persistence.db
            .update(allowList)
            .set({ state: "disabled" })
            .where(eq(allowList.email, sam.email));
        const record = (email: string, udid = nextUdid()) =>
            recordDevice(context, admin, { email, udid, label: "iPhone" });

        await expect(record("nobody@example.com")).rejects.toMatchObject({
            code: "member.not-found",
        });
        await expect(record(sam.email)).rejects.toMatchObject({ code: "member.inactive" });
        await expect(record(admin.email, "00008110000A1B2C3D4E5F60")).rejects.toMatchObject({
            code: "device.invalid-identifier",
        });
    });

    it("is for administrators only", async () => {
        const context = await testContext();
        const sam = await seedMember(context, "sam@example.com");
        await expect(
            recordDevice(context, sam, { email: sam.email, udid: nextUdid(), label: "iPhone" }),
        ).rejects.toMatchObject({ code: "auth.forbidden" });
    });
});

describe("retryDeviceRegistration", () => {
    it("returns a failed registration to pending, to be tried again now", async () => {
        const context = await testContext();
        const admin = await seedMember(context, "admin@example.com", "administrator");
        const sam = await seedMember(context, "sam@example.com");
        const device = await seedDevice(context, sam, {
            state: "failed",
            detail: "Quota reached.",
        });
        await context.persistence.db.update(appleDevices).set({ attempts: 4 });
        context.clock.advance(minute);

        const retried = await retryDeviceRegistration(context, admin, device.id);

        expect(retried.registration).toEqual({
            state: "pending",
            detail: null,
            updatedAt: context.clock.now(),
        });
        const [registration] = await context.persistence.db.select().from(appleDevices);
        expect(registration).toMatchObject({ attempts: 0, nextAttemptAt: context.clock.now() });
    });

    it("refuses a registration that has not failed, and an unknown device", async () => {
        const context = await testContext();
        const admin = await seedMember(context, "admin@example.com", "administrator");
        const device = await seedDevice(context, admin, { state: "enabled" });

        await expect(retryDeviceRegistration(context, admin, device.id)).rejects.toMatchObject({
            code: "device.registration-not-failed",
        });
        await expect(retryDeviceRegistration(context, admin, "dev_unknown")).rejects.toMatchObject({
            code: "device.not-found",
        });
    });

    it("is for administrators only", async () => {
        const context = await testContext();
        const sam = await seedMember(context, "sam@example.com");
        const device = await seedDevice(context, sam, { state: "failed" });
        await expect(retryDeviceRegistration(context, sam, device.id)).rejects.toMatchObject({
            code: "auth.forbidden",
        });
    });
});
