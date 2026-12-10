import { drainDeviceRegistrations, drainWebhookDeliveries } from "@gotpkg/server-core";
import { appleDevices } from "@gotpkg/server-core/db";
import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";

import type { OpenServer } from "../index";
import type { TestServer } from "../server";

import { type DeviceBody, enroll, myDevices, nextUdid } from "../devices";
import { ADMIN_EMAIL, PKG_TEAM_ID } from "../harness";
import { publish } from "../publishing";
import { json } from "../server";

type DevicePage = { items: DeviceBody[]; nextCursor: string | null };

/** What the registration run would have learned from Apple about a UDID. */
async function registration(
    server: TestServer,
    udid: string,
    state: "enabled" | "failed",
    detail: string | null = null,
): Promise<void> {
    await server.harness.context.persistence.db
        .update(appleDevices)
        .set({ state, detail, attempts: 3 })
        .where(eq(appleDevices.udid, udid));
}

export function deviceAdministrationCases(open: OpenServer): void {
    describe("device administration", () => {
        it("lists every member's devices, and the apps whose current build misses each", async () => {
            const server = await open();
            const admin = await server.bootstrapAdministrator();
            const sam = await server.member(admin, "sam@example.test");
            const missing = nextUdid();
            const covered = nextUdid();
            await enroll(server, sam, { udid: missing });
            await enroll(server, admin, { udid: covered });
            await enroll(server, sam);
            await registration(server, missing, "enabled");
            await registration(server, covered, "enabled");
            const app = await publish(admin.browser, { teamId: PKG_TEAM_ID, devices: [covered] });

            const page = await json<DevicePage>(await admin.browser.get("/api/devices?limit=2"));
            expect(page.items).toHaveLength(2);
            const rest = await json<DevicePage>(
                await admin.browser.get(`/api/devices?limit=2&cursor=${page.nextCursor}`),
            );
            expect(rest.nextCursor).toBeNull();
            const all = [...page.items, ...rest.items];
            expect(all.map(device => device.member.email).sort()).toEqual([
                "admin@server.test",
                "sam@example.test",
                "sam@example.test",
            ]);
            expect(all.find(device => device.udid === missing)?.missingApps).toEqual([
                expect.objectContaining({ appId: app.app.id, artifactId: app.artifact.id }),
            ]);
            const pending = await json<DevicePage>(
                await admin.browser.get("/api/devices?pending=true"),
            );
            expect(pending.items.map(device => device.udid)).toEqual([missing]);
        });

        it("records a device for an active member, and refuses anyone else's", async () => {
            const server = await open();
            const admin = await server.bootstrapAdministrator();
            const sam = await server.member(admin, "sam@example.test");
            await server.invitationLink(admin, "invited@example.test");
            const udid = nextUdid();

            const recorded = await admin.browser.post("/api/devices", {
                email: "sam@example.test",
                udid: udid.toLowerCase(),
                label: "Sam's old iPhone",
                model: "iPhone14,2",
            });

            expect(recorded.status).toBe(201);
            expect(await recorded.json()).toMatchObject({
                udid,
                label: "Sam's old iPhone",
                name: null,
                model: "iPhone14,2",
                registration: { state: "pending" },
                missingApps: [],
            });
            expect((await myDevices(sam)).items.map(device => device.udid)).toEqual([udid]);
            const refusals = [
                [{ email: "nobody@example.test", udid: nextUdid() }, 404, "member.not-found"],
                [{ email: "invited@example.test", udid: nextUdid() }, 403, "member.inactive"],
                [{ email: admin.email, udid }, 409, "device.taken"],
                [
                    { email: admin.email, udid: "00008110-000A1B2C3D4E5F6Z" },
                    422,
                    "device.invalid-identifier",
                ],
            ] as const;
            for (const [body, status, code] of refusals) {
                const refused = await admin.browser.post("/api/devices", {
                    ...body,
                    label: "iPhone",
                });
                expect(refused.status, code).toBe(status);
                expect(await refused.json()).toMatchObject({ code });
            }
        });

        it("retries a registration Apple refused", async () => {
            const server = await open();
            const admin = await server.bootstrapAdministrator();
            const sam = await server.member(admin, "sam@example.test");
            const udid = nextUdid();
            await enroll(server, sam, { udid });
            await registration(server, udid, "failed", "The team has no device slots left.");
            const [device] = (await myDevices(sam)).items;
            expect(device?.registration).toMatchObject({
                state: "failed",
                detail: "The team has no device slots left.",
            });
            expect(device?.pkgStatus).toBe("action-needed");

            const retried = await admin.browser.post(
                `/api/devices/${device?.id}/registration-retry`,
            );

            expect(retried.status).toBe(200);
            expect(await retried.json()).toMatchObject({
                registration: { state: "pending", detail: null },
                pkgStatus: "registering",
            });
            const again = await admin.browser.post(`/api/devices/${device?.id}/registration-retry`);
            expect(again.status).toBe(409);
            expect(await again.json()).toMatchObject({ code: "device.registration-not-failed" });
            const unknown = await admin.browser.post("/api/devices/dev_unknown/registration-retry");
            expect(unknown.status).toBe(404);
        });

        it("announces a device Apple already enabled when an administrator records it again", async () => {
            const server = await open();
            const admin = await server.bootstrapAdministrator();
            const sam = await server.member(admin, "sam@example.test");
            const udid = nextUdid();
            await publish(admin.browser, { teamId: PKG_TEAM_ID, devices: [nextUdid()] });
            const hooked = await admin.browser.post("/api/webhooks", {
                url: "https://hooks.example.test/pkg",
                events: ["device.enabled", "reprovision.needed"],
            });
            expect(hooked.status).toBe(201);
            await enroll(server, sam, { udid });
            await drainDeviceRegistrations(server.harness.context);
            const [enrolled] = (await myDevices(sam)).items;
            expect((await sam.browser.delete(`/api/me/devices/${enrolled?.id}`)).status).toBe(204);
            const emailed = server.emailsTo(ADMIN_EMAIL).length;

            const recorded = await admin.browser.post("/api/devices", {
                email: sam.email,
                udid,
                label: "Sam's iPhone",
            });

            expect(recorded.status).toBe(201);
            const { id } = await json<DeviceBody>(recorded);
            await drainWebhookDeliveries(server.harness.context);
            const announced = server.harness.webhooks.requests
                .map(
                    request =>
                        JSON.parse(request.body) as {
                            type: string;
                            data: { device: { id: string } };
                        },
                )
                .filter(event => event.data.device.id === id)
                .map(event => event.type);
            expect(announced.sort()).toEqual(["device.enabled", "reprovision.needed"]);
            expect(server.emailsTo(ADMIN_EMAIL)).toHaveLength(emailed + 1);
            expect(server.lastEmailTo(ADMIN_EMAIL).text).toContain("Sam's iPhone");
        });

        it("keeps device administration to administrators", async () => {
            const server = await open();
            const admin = await server.bootstrapAdministrator();
            const sam = await server.member(admin, "sam@example.test");
            await enroll(server, sam);
            const [device] = (await myDevices(sam)).items;

            for (const response of [
                await sam.browser.get("/api/devices"),
                await sam.browser.post("/api/devices", {
                    email: sam.email,
                    udid: nextUdid(),
                    label: "iPhone",
                }),
                await sam.browser.post(`/api/devices/${device?.id}/registration-retry`),
            ]) {
                expect(response.status).toBe(403);
                expect(await response.json()).toMatchObject({ code: "auth.forbidden" });
            }
        });
    });
}
