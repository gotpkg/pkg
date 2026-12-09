import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";

import { testContext } from "../../test/context";
import { seedDevice } from "../../test/devices";
import { seedMember } from "../../test/members";
import { asPublisher, publishFixture } from "../../test/publishing";
import { appleDevices, devices } from "../db/provisioning";
import { listMyDevices, removeMyDevice, updateMyDevice } from "./member-devices";

const minute = 60_000;

describe("listMyDevices", () => {
    it("lists the member's own devices newest first, with how many they may have", async () => {
        const context = await testContext();
        const sam = await seedMember(context, "sam@example.com");
        const kim = await seedMember(context, "kim@example.com");
        const older = await seedDevice(context, sam, { label: "Old iPhone" });
        context.clock.advance(minute);
        const newer = await seedDevice(context, sam, { label: "New iPad" });
        await seedDevice(context, kim);
        const removed = await seedDevice(context, sam);
        await removeMyDevice(context, sam, removed.id);

        const mine = await listMyDevices(context, sam);

        expect(mine.limit).toBe(5);
        expect(mine.items.map(device => device.id)).toEqual([newer.id, older.id]);
        expect(mine.items[0]).toMatchObject({
            udid: newer.udid,
            label: "New iPad",
            member: { memberId: sam.memberId, name: sam.name, email: sam.email },
            missingApps: null,
        });
    });

    it("reports each device's registration and whether pkg's current build covers it", async () => {
        const context = await testContext();
        const admin = await seedMember(context, "admin@example.com", "administrator");
        const sam = await seedMember(context, "sam@example.com");
        const registering = await seedDevice(context, sam, { state: "pending" });
        const waiting = await seedDevice(context, sam, { state: "enabled" });
        const covered = await seedDevice(context, sam, { state: "enabled" });
        const failed = await seedDevice(context, sam, {
            state: "failed",
            detail: "Quota reached.",
        });
        await publishFixture(context, asPublisher(admin), {
            teamId: context.config.public.pkgApp.teamId,
            bundleId: context.config.public.pkgApp.bundleId,
            name: "pkg",
            devices: [covered.udid],
        });

        const { items } = await listMyDevices(context, sam);

        const byId = new Map(items.map(device => [device.id, device]));
        expect(byId.get(registering.id)).toMatchObject({
            registration: { state: "pending", detail: null },
            pkgStatus: "registering",
        });
        expect(byId.get(waiting.id)?.pkgStatus).toBe("waiting-for-build");
        expect(byId.get(covered.id)?.pkgStatus).toBe("ready");
        expect(byId.get(failed.id)).toMatchObject({
            registration: { state: "failed", detail: "Quota reached." },
            pkgStatus: "action-needed",
        });
    });

    it("reports devices as manual when the server has no App Store Connect key", async () => {
        const context = await testContext();
        const sam = await seedMember(context, "sam@example.com");
        await seedDevice(context, sam, { state: "pending" });

        const { items } = await listMyDevices({ ...context, apple: null }, sam);

        expect(items[0]).toMatchObject({
            registration: { state: "manual" },
            pkgStatus: "action-needed",
        });
    });

    it("shows an administrator the apps whose current build misses their enabled device", async () => {
        const context = await testContext();
        const admin = await seedMember(context, "admin@example.com", "administrator");
        const enabled = await seedDevice(context, admin, { state: "enabled" });
        context.clock.advance(minute);
        const pending = await seedDevice(context, admin, { state: "pending" });
        const pkg = await publishFixture(context, asPublisher(admin), {
            teamId: context.config.public.pkgApp.teamId,
            bundleId: context.config.public.pkgApp.bundleId,
            name: "pkg",
        });

        const { items } = await listMyDevices(context, admin);

        expect(items.map(device => device.id)).toEqual([pending.id, enabled.id]);
        expect(items[0]?.missingApps).toEqual([]);
        expect(items[1]?.missingApps).toEqual([
            expect.objectContaining({
                appId: pkg.app.id,
                artifactId: pkg.artifact.id,
                name: "pkg",
            }),
        ]);
    });
});

describe("updateMyDevice", () => {
    it("renames the member's device, trimming the label", async () => {
        const context = await testContext();
        const sam = await seedMember(context, "sam@example.com");
        const device = await seedDevice(context, sam);
        context.clock.advance(minute);

        const renamed = await updateMyDevice(context, sam, device.id, { label: "  Work iPhone " });

        expect(renamed).toMatchObject({
            id: device.id,
            label: "Work iPhone",
            updatedAt: context.clock.now(),
        });
        expect((await listMyDevices(context, sam)).items[0]?.label).toBe("Work iPhone");
    });

    it("refuses a label that is blank or longer than 100 characters", async () => {
        const context = await testContext();
        const sam = await seedMember(context, "sam@example.com");
        const device = await seedDevice(context, sam);
        for (const label of ["   ", "x".repeat(101)]) {
            await expect(updateMyDevice(context, sam, device.id, { label })).rejects.toMatchObject({
                code: "device.label-required",
            });
        }
    });

    it("finds neither another member's device nor a removed one", async () => {
        const context = await testContext();
        const sam = await seedMember(context, "sam@example.com");
        const kim = await seedMember(context, "kim@example.com");
        const kims = await seedDevice(context, kim);
        const removed = await seedDevice(context, sam);
        await removeMyDevice(context, sam, removed.id);
        for (const id of [kims.id, removed.id, "dev_unknown"]) {
            await expect(updateMyDevice(context, sam, id, { label: "Mine" })).rejects.toMatchObject(
                {
                    code: "device.not-found",
                },
            );
        }
    });
});

describe("removeMyDevice", () => {
    it("removes the device from the member's list and leaves its registration with Apple", async () => {
        const context = await testContext();
        const sam = await seedMember(context, "sam@example.com");
        const device = await seedDevice(context, sam, { state: "enabled" });

        await removeMyDevice(context, sam, device.id);

        expect((await listMyDevices(context, sam)).items).toEqual([]);
        const [row] = await context.persistence.db
            .select()
            .from(devices)
            .where(eq(devices.id, device.id));
        expect(row?.removedAt).toEqual(context.clock.now());
        const [registration] = await context.persistence.db.select().from(appleDevices);
        expect(registration?.state).toBe("enabled");
        await expect(removeMyDevice(context, sam, device.id)).rejects.toMatchObject({
            code: "device.not-found",
        });
    });

    it("refuses another member's device", async () => {
        const context = await testContext();
        const sam = await seedMember(context, "sam@example.com");
        const kim = await seedMember(context, "kim@example.com");
        const kims = await seedDevice(context, kim);

        await expect(removeMyDevice(context, sam, kims.id)).rejects.toMatchObject({
            code: "device.not-found",
        });
        expect((await listMyDevices(context, kim)).items).toHaveLength(1);
    });
});
