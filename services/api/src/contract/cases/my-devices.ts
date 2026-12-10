import { describe, expect, it } from "vitest";

import type { OpenServer } from "../index";

import { enroll, myDevices, nextUdid } from "../devices";
import { json } from "../server";

export function myDeviceCases(open: OpenServer): void {
    describe("a member's devices", () => {
        it("refreshes a device its member enrolls again, keeping the label they chose", async () => {
            const server = await open();
            const admin = await server.bootstrapAdministrator();
            const sam = await server.member(admin, "sam@example.test");
            const udid = nextUdid();
            await enroll(server, sam, { udid });
            const [device] = (await myDevices(sam)).items;
            const renamed = await sam.browser.patch(`/api/me/devices/${device?.id}`, {
                label: "  Work iPhone ",
            });
            expect(renamed.status).toBe(200);
            expect(await renamed.json()).toMatchObject({ label: "Work iPhone" });

            const again = await enroll(server, sam, {
                udid,
                version: "25A100",
                deviceName: "Sam's new name",
            });

            expect(again).toBe("/?enrollment=received");
            expect((await myDevices(sam)).items).toEqual([
                expect.objectContaining({
                    id: device?.id,
                    label: "Work iPhone",
                    name: "Sam's new name",
                    osBuild: "25A100",
                }),
            ]);
        });

        it("lets a member remove their own devices only", async () => {
            const server = await open();
            const admin = await server.bootstrapAdministrator();
            const sam = await server.member(admin, "sam@example.test");
            const kim = await server.member(admin, "kim@example.test");
            await enroll(server, sam);
            await enroll(server, kim);
            const [samsDevice] = (await myDevices(sam)).items;
            const [kimsDevice] = (await myDevices(kim)).items;

            const others = await sam.browser.delete(`/api/me/devices/${kimsDevice?.id}`);
            expect(others.status).toBe(404);
            expect(await others.json()).toMatchObject({ code: "device.not-found" });
            const renameOthers = await sam.browser.patch(`/api/me/devices/${kimsDevice?.id}`, {
                label: "Mine now",
            });
            expect(renameOthers.status).toBe(404);
            expect((await sam.browser.delete(`/api/me/devices/${samsDevice?.id}`)).status).toBe(
                204,
            );
            expect((await sam.browser.delete(`/api/me/devices/${samsDevice?.id}`)).status).toBe(
                404,
            );
            expect((await myDevices(sam)).items).toEqual([]);
            expect((await myDevices(kim)).items).toHaveLength(1);
        });

        it("leaves registration to the operator on a server without an App Store Connect key", async () => {
            const server = await open({ appleConfigured: false });
            const admin = await server.bootstrapAdministrator();
            const sam = await server.member(admin, "sam@example.test");
            await enroll(server, sam);

            expect((await myDevices(sam)).items[0]).toMatchObject({
                registration: { state: "manual", detail: null },
                pkgStatus: "action-needed",
            });
        });

        it("frees a removed member's devices for others to enroll", async () => {
            const server = await open();
            const admin = await server.bootstrapAdministrator();
            const sam = await server.member(admin, "sam@example.test");
            const kim = await server.member(admin, "kim@example.test");
            const udid = nextUdid();
            await enroll(server, sam, { udid });

            const removed = await admin.browser.delete("/api/members/sam%40example.test");
            expect(removed.status).toBe(200);

            const listed = await json<{ items: unknown[] }>(
                await admin.browser.get("/api/devices"),
            );
            expect(listed.items).toEqual([]);
            expect(await enroll(server, kim, { udid })).toBe("/?enrollment=received");
        });

        it("remembers that the member's iPhone is already registered", async () => {
            const server = await open();
            const admin = await server.bootstrapAdministrator();
            const sam = await server.member(admin, "sam@example.test", "member", "Sam");
            expect(await (await sam.browser.get("/api/me")).json()).toMatchObject({
                deviceEnrollmentSkipped: false,
            });

            const skipped = await sam.browser.patch("/api/me", { deviceEnrollmentSkipped: true });
            expect(skipped.status).toBe(200);
            expect(await skipped.json()).toMatchObject({
                deviceEnrollmentSkipped: true,
                name: "Sam",
            });
            const renamed = await sam.browser.patch("/api/me", { name: "Sam Doe" });
            expect(await renamed.json()).toMatchObject({
                deviceEnrollmentSkipped: true,
                name: "Sam Doe",
            });
            const offered = await sam.browser.patch("/api/me", { deviceEnrollmentSkipped: false });
            expect(await offered.json()).toMatchObject({ deviceEnrollmentSkipped: false });
        });
    });
}
