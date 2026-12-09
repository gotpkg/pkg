import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";

import { testContext } from "../../test/context";
import { seedDevice } from "../../test/devices";
import { seedMember } from "../../test/members";
import { deviceEnrollments, devices } from "../db/provisioning";
import { createDeviceEnrollment } from "../devices/enrollments";
import { removeMember } from "./removal";

describe("removeMember", () => {
    it("removes a disabled member's devices and ends their unfinished enrollments", async () => {
        const context = await testContext();
        const admin = await seedMember(context, "admin@example.com", "administrator");
        const sam = await seedMember(context, "sam@example.com");
        const kim = await seedMember(context, "kim@example.com");
        const samsDevice = await seedDevice(context, sam);
        const kimsDevice = await seedDevice(context, kim);
        const open = await createDeviceEnrollment(context, sam, {});
        const kimsEnrollment = await createDeviceEnrollment(context, kim, {});
        context.clock.advance(1000);

        const receipt = await removeMember(context, admin, sam.email);

        expect(receipt.outcome).toBe("account-disabled");
        const { db } = context.persistence;
        const removedAt = async (id: string) =>
            (await db.select().from(devices).where(eq(devices.id, id)))[0]?.removedAt;
        expect(await removedAt(samsDevice.id)).toEqual(context.clock.now());
        expect(await removedAt(kimsDevice.id)).toBeNull();
        const expiresAt = async (id: string) =>
            (await db.select().from(deviceEnrollments).where(eq(deviceEnrollments.id, id)))[0]
                ?.expiresAt;
        expect(await expiresAt(open.id)).toEqual(context.clock.now());
        expect(await expiresAt(kimsEnrollment.id)).toEqual(kimsEnrollment.expiresAt);
    });
});
