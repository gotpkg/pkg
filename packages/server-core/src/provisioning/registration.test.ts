import { eq } from "drizzle-orm";
import { describe, expect, it, vi } from "vitest";

import { testContext, type TestContext } from "../../test/context";
import { seedDevice } from "../../test/enrolled-devices";
import { seedMember } from "../../test/members";
import { appleDevices } from "../db/provisioning";
import { AppleDeveloperError } from "../ports";
import { appleDeviceName } from "./apple-step";
import { drainDeviceRegistrations } from "./registration";

const DEVICE = "00008110-000A1B2C3D4E5F6A";
const SECOND = "00008110-0000000000000002";
const THIRD = "00008110-0000000000000003";
const minute = 60 * 1000;

async function registering(limits = {}) {
    const context = await testContext({ uploadPartBytes: 4096, ...limits });
    const member = await seedMember(context, "sam@example.com", "member", "Sam Example");
    return { context, member };
}

async function registration(context: TestContext, udid = DEVICE) {
    const [row] = await context.persistence.db
        .select()
        .from(appleDevices)
        .where(eq(appleDevices.udid, udid));
    if (!row) throw new Error(`No registration for ${udid}`);
    return row;
}

describe("drainDeviceRegistrations", () => {
    it("does nothing without an App Store Connect key", async () => {
        const { context, member } = await registering();
        await seedDevice(context, member, { udid: DEVICE });

        const summary = await drainDeviceRegistrations({ ...context, apple: null });

        expect(summary).toEqual({
            claimed: 0,
            enabled: 0,
            processing: 0,
            retrying: 0,
            failed: 0,
            skipped: 0,
        });
        expect((await registration(context)).state).toBe("pending");
        expect(context.apple.calls).toEqual([]);
    });

    it("adopts a device already on the team, whatever the case of its UDID, without registering it", async () => {
        const { context, member } = await registering();
        const existing = context.apple.addDevice(DEVICE.toLowerCase(), "ENABLED");
        await seedDevice(context, member, { udid: DEVICE });

        const summary = await drainDeviceRegistrations(context);

        expect(summary).toMatchObject({ claimed: 1, enabled: 1 });
        expect(await registration(context)).toMatchObject({
            state: "enabled",
            appleId: existing.id,
            detail: null,
            enabledAt: context.clock.now(),
            leaseOwner: null,
        });
        expect(context.apple.calls).not.toContain("registerDevice");
    });

    it("enables again a device Apple shows disabled, without using another slot", async () => {
        const { context, member } = await registering();
        const existing = context.apple.addDevice(DEVICE, "DISABLED");
        await seedDevice(context, member, { udid: DEVICE });

        await drainDeviceRegistrations(context);

        expect(context.apple.devices.get(existing.id)?.status).toBe("ENABLED");
        expect(context.apple.devices.size).toBe(1);
        expect(await registration(context)).toMatchObject({
            state: "enabled",
            appleId: existing.id,
        });
    });

    it("registers a new device named after its member and label, cut to Apple's 50 characters", async () => {
        const { context, member } = await registering();
        await seedDevice(context, member, {
            udid: DEVICE,
            label: "iPhone 15 Pro Max with a very long label",
        });

        await drainDeviceRegistrations(context);

        const [registered] = [...context.apple.devices.values()];
        expect(registered?.udid).toBe(DEVICE);
        expect(registered?.name).toBe(
            "Sam Example – iPhone 15 Pro Max with a very long label".slice(0, 50),
        );
        expect(await registration(context)).toMatchObject({
            state: "enabled",
            appleId: registered?.id,
        });
    });

    it("checks a device Apple is processing again after the poll interval until Apple enables it", async () => {
        const { context, member } = await registering({
            registrationProcessingPollMs: 30 * minute,
        });
        context.apple.registrationStatus = "PROCESSING";
        await seedDevice(context, member, { udid: DEVICE });

        expect(await drainDeviceRegistrations(context)).toMatchObject({ processing: 1 });
        const processing = await registration(context);
        expect(processing).toMatchObject({
            state: "processing",
            nextAttemptAt: new Date(context.clock.now().getTime() + 30 * minute),
            enabledAt: null,
        });

        context.apple.setStatus(DEVICE, "ENABLED");
        context.clock.advance(30 * minute - 1);
        expect(await drainDeviceRegistrations(context)).toMatchObject({ claimed: 0 });
        context.clock.advance(1);
        expect(await drainDeviceRegistrations(context)).toMatchObject({ enabled: 1 });
        expect(await registration(context)).toMatchObject({
            state: "enabled",
            appleId: processing.appleId,
        });
        expect(context.apple.calls.filter(call => call === "registerDevice")).toHaveLength(1);
        expect(context.apple.calls.at(-1)).toBe("readDevice");
    });

    it("keeps a device pending after transient failures and retries with growing backoff", async () => {
        const { context, member } = await registering({
            registrationRetryBaseMs: minute,
            registrationRetryMaxMs: 60 * minute,
        });
        context.apple.fail("findDevice", new AppleDeveloperError("transient", "Busy.", 503));
        context.apple.fail("findDevice", new AppleDeveloperError("transient", "Still busy.", 503));
        await seedDevice(context, member, { udid: DEVICE });

        expect(await drainDeviceRegistrations(context)).toMatchObject({ retrying: 1 });
        expect(await registration(context)).toMatchObject({
            state: "pending",
            attempts: 1,
            detail: "Busy.",
            nextAttemptAt: new Date(context.clock.now().getTime() + minute),
            leaseOwner: null,
        });
        expect(await drainDeviceRegistrations(context)).toMatchObject({ claimed: 0 });

        context.clock.advance(minute);
        await drainDeviceRegistrations(context);
        expect(await registration(context)).toMatchObject({
            attempts: 2,
            detail: "Still busy.",
            nextAttemptAt: new Date(context.clock.now().getTime() + 2 * minute),
        });

        context.clock.advance(2 * minute);
        await drainDeviceRegistrations(context);
        expect(await registration(context)).toMatchObject({
            state: "enabled",
            attempts: 0,
            detail: null,
        });
    });

    it("fails a device with Apple's explanation after a permanent refusal and leaves it alone", async () => {
        const { context, member } = await registering();
        const refusal = "You have reached the maximum number of devices for this platform.";
        context.apple.fail("registerDevice", new AppleDeveloperError("permanent", refusal, 409));
        await seedDevice(context, member, { udid: DEVICE });

        expect(await drainDeviceRegistrations(context)).toMatchObject({ failed: 1 });
        expect(await registration(context)).toMatchObject({
            state: "failed",
            detail: refusal,
            leaseOwner: null,
        });

        context.clock.advance(24 * 60 * minute);
        expect(await drainDeviceRegistrations(context)).toMatchObject({ claimed: 0 });
    });

    it("never handles one device in two concurrent runs", async () => {
        const { context, member } = await registering();
        const other = await seedMember(context, "kim@example.com");
        await seedDevice(context, member, { udid: DEVICE });
        await seedDevice(context, member, { udid: SECOND, label: "iPad" });
        await seedDevice(context, other, { udid: THIRD });

        const summaries = await Promise.all([
            drainDeviceRegistrations(context),
            drainDeviceRegistrations(context),
            drainDeviceRegistrations(context),
        ]);

        expect(summaries.reduce((total, summary) => total + summary.claimed, 0)).toBe(3);
        expect(context.apple.calls.filter(call => call === "registerDevice")).toHaveLength(3);
        expect(context.apple.devices.size).toBe(3);
    });

    it("leaves a device another run holds until that run's lease expires", async () => {
        const { context, member } = await registering({ registrationLeaseMs: 5 * minute });
        await seedDevice(context, member, { udid: DEVICE });
        await context.persistence.db
            .update(appleDevices)
            .set({
                leaseOwner: "reg_other",
                leaseUntil: new Date(context.clock.now().getTime() + 5 * minute),
            })
            .where(eq(appleDevices.udid, DEVICE));

        expect(await drainDeviceRegistrations(context)).toMatchObject({ claimed: 0 });
        context.clock.advance(5 * minute);
        expect(await drainDeviceRegistrations(context)).toMatchObject({ claimed: 1, enabled: 1 });
    });

    it("leaves registrations no active device holds alone, and takes one up when its UDID is enrolled again", async () => {
        const { context, member } = await registering();
        await seedDevice(context, member, { udid: DEVICE, removed: true });
        await seedDevice(context, member, { udid: SECOND, state: "processing", removed: true });
        await context.persistence.db
            .update(appleDevices)
            .set({ appleId: "DEV_SECOND", attempts: 3, detail: "Busy." })
            .where(eq(appleDevices.udid, SECOND));

        expect(await drainDeviceRegistrations(context)).toMatchObject({ claimed: 0 });
        expect(context.apple.calls).toEqual([]);
        expect(await registration(context, SECOND)).toMatchObject({
            state: "processing",
            appleId: "DEV_SECOND",
            attempts: 3,
        });

        await seedDevice(context, member, { udid: DEVICE, label: "Back again" });
        expect(await drainDeviceRegistrations(context)).toMatchObject({ claimed: 1, enabled: 1 });
        expect([...context.apple.devices.values()][0]?.name).toBe("Sam Example – Back again");
    });

    it("adopts the device when another run registered the UDID first", async () => {
        const { context, member } = await registering();
        await seedDevice(context, member, { udid: DEVICE });
        const { apple } = context;
        // Another run registers the UDID between this run's lookup and its registration.
        vi.spyOn(apple, "findDevice").mockImplementationOnce(async udid => {
            apple.addDevice(udid, "ENABLED");
            return null;
        });

        expect(await drainDeviceRegistrations(context)).toMatchObject({ enabled: 1, failed: 0 });
        expect(await registration(context)).toMatchObject({
            state: "enabled",
            appleId: [...apple.devices.values()][0]?.id,
        });
        expect(apple.devices.size).toBe(1);
    });
});

describe("appleDeviceName", () => {
    it("never cuts inside a character and never exceeds 50 UTF-16 units", () => {
        const name = appleDeviceName("Sam", `${"x".repeat(40)}👨‍👩‍👧 iPhone`);

        expect(name).toBe(`Sam – ${"x".repeat(40)}`);
        expect(appleDeviceName("Zoë", "iPhone")).toBe("Zoë – iPhone");
    });
});
