import {
    buildDeviceResponse,
    expandingBinaryPlist,
    profileSigningCa,
    profileSigningEcCertificate,
    profileSigningEcKey,
    profileSigningRsaCertificate,
    profileSigningRsaKey,
    xmlPlist,
} from "@gotpkg/server-core/testing";
import { describe, expect, it } from "vitest";

import type { OpenServer } from "../index";

import {
    answer,
    enroll,
    myDevices,
    nextUdid,
    profileChallenge,
    returnedTo,
    startEnrollment,
} from "../devices";
import { PKG_BUNDLE_ID, PKG_SERVER_ORIGIN, PKG_TEAM_ID } from "../harness";
import { publish } from "../publishing";
import { deviceAdministrationCases } from "./device-administration";
import { myDeviceCases } from "./my-devices";

const MINUTE = 60 * 1000;

export function deviceCases(open: OpenServer): void {
    describe("device enrollment", () => {
        it("enrolls an iPhone through its profile and sends the member back to the website", async () => {
            const server = await open();
            const admin = await server.bootstrapAdministrator();
            const sam = await server.member(admin, "sam@example.test", "member", "Sam Doe");
            const enrollment = await startEnrollment(sam, "settings");
            expect(enrollment.profileUrl).toBe(
                `${PKG_SERVER_ORIGIN}/api/me/device-enrollments/${enrollment.id}/profile`,
            );

            const profile = await sam.browser.get(new URL(enrollment.profileUrl).pathname);
            expect(profile.status).toBe(200);
            expect(profile.headers.get("Content-Type")).toBe("application/x-apple-aspen-config");
            expect(profile.headers.get("Cache-Control")).toBe("private, no-store");
            expect(profile.headers.get("Content-Disposition")).toMatch(
                /^attachment; filename="[^"]+\.mobileconfig"$/,
            );
            const text = await profile.text();
            expect(text).toContain("<string>Profile Service</string>");
            expect(text).toContain(
                `<string>${PKG_SERVER_ORIGIN}/api/device-enrollments/responses</string>`,
            );
            const challenge = await profileChallenge(sam, enrollment);
            const udid = nextUdid();

            const answered = await answer(server, buildDeviceResponse({ udid, challenge }));

            expect(returnedTo(answered)).toBe("/settings/devices?enrollment=received");
            const mine = await myDevices(sam);
            expect(mine.limit).toBe(5);
            expect(mine.items).toEqual([
                expect.objectContaining({
                    udid,
                    label: "Sam's iPhone",
                    name: "Sam's iPhone",
                    model: "iPhone17,1",
                    osBuild: "24A335",
                    member: { memberId: sam.memberId, name: "Sam Doe", email: "sam@example.test" },
                    registration: expect.objectContaining({ state: "pending" }),
                    pkgStatus: "registering",
                    missingApps: null,
                }),
            ]);
        });

        it("reports a device ready once pkg's current build covers it", async () => {
            const server = await open();
            const admin = await server.bootstrapAdministrator();
            const sam = await server.member(admin, "sam@example.test");
            const udid = nextUdid();
            await enroll(server, sam, { udid });

            await publish(admin.browser, {
                teamId: PKG_TEAM_ID,
                bundleId: PKG_BUNDLE_ID,
                name: "pkg",
                devices: [udid],
            });

            expect((await myDevices(sam)).items[0]?.pkgStatus).toBe("ready");
        });

        for (const [kind, certificate, key] of [
            ["an RSA", profileSigningRsaCertificate, profileSigningRsaKey],
            ["an ECDSA", profileSigningEcCertificate, profileSigningEcKey],
        ] as const) {
            it(`signs the profile with ${kind} profile-signing certificate`, async () => {
                const server = await open({
                    variables: {
                        PKG_SERVER_PROFILE_SIGNING_CERTIFICATE: certificate + profileSigningCa,
                        PKG_SERVER_PROFILE_SIGNING_KEY: key,
                    },
                });
                const admin = await server.bootstrapAdministrator();
                const sam = await server.member(admin, "sam@example.test");
                const enrollment = await startEnrollment(sam);

                const profile = await sam.browser.get(new URL(enrollment.profileUrl).pathname);

                expect(profile.status).toBe(200);
                expect(profile.headers.get("Content-Type")).toBe(
                    "application/x-apple-aspen-config",
                );
                const bytes = new Uint8Array(await profile.arrayBuffer());
                expect(bytes[0]).toBe(0x30);
                const text = new TextDecoder("latin1").decode(bytes);
                expect(text).toContain("<string>Profile Service</string>");
                expect(text).toContain("pkg test profile-signing CA");
                const challenge = await profileChallenge(sam, enrollment);
                const answered = await answer(
                    server,
                    buildDeviceResponse({ udid: nextUdid(), challenge }),
                );
                expect(returnedTo(answered)).toBe("/?enrollment=received");
            });
        }

        it("completes an enrollment once", async () => {
            const server = await open();
            const admin = await server.bootstrapAdministrator();
            const sam = await server.member(admin, "sam@example.test");
            const enrollment = await startEnrollment(sam);
            const body = buildDeviceResponse({
                udid: nextUdid(),
                challenge: await profileChallenge(sam, enrollment),
            });
            expect(returnedTo(await answer(server, body))).toBe("/?enrollment=received");

            expect(returnedTo(await answer(server, body))).toBe("/?enrollment=used");
            const profile = await sam.browser.get(new URL(enrollment.profileUrl).pathname);
            expect(profile.status).toBe(409);
            expect(await profile.json()).toMatchObject({ code: "enrollment.used" });
        });

        it("refuses an enrollment after 15 minutes", async () => {
            const server = await open();
            const admin = await server.bootstrapAdministrator();
            const sam = await server.member(admin, "sam@example.test");
            const enrollment = await startEnrollment(sam, "settings");
            const challenge = await profileChallenge(sam, enrollment);
            server.harness.clock.advance(15 * MINUTE);

            const profile = await sam.browser.get(new URL(enrollment.profileUrl).pathname);
            expect(profile.status).toBe(410);
            expect(await profile.json()).toMatchObject({ code: "enrollment.expired" });
            const answered = await answer(
                server,
                buildDeviceResponse({ udid: nextUdid(), challenge }),
            );
            expect(returnedTo(answered)).toBe("/settings/devices?enrollment=expired");
            expect((await myDevices(sam)).items).toEqual([]);
        });

        it("sends an answer no enrollment expects to the home page", async () => {
            const server = await open();
            const answered = await answer(
                server,
                buildDeviceResponse({ udid: nextUdid(), challenge: "not-a-challenge" }),
            );
            expect(returnedTo(answered)).toBe("/?enrollment=unknown");
        });

        it("keeps an enrollment and its profile to the member who started it", async () => {
            const server = await open();
            const admin = await server.bootstrapAdministrator();
            const sam = await server.member(admin, "sam@example.test");
            const kim = await server.member(admin, "kim@example.test");
            const enrollment = await startEnrollment(sam);

            const profile = await kim.browser.get(new URL(enrollment.profileUrl).pathname);
            expect(profile.status).toBe(404);
            expect(await profile.json()).toMatchObject({ code: "enrollment.not-found" });
            expect(
                (await server.anonymous().get(new URL(enrollment.profileUrl).pathname)).status,
            ).toBe(401);
        });

        it("never moves a device enrolled to another member", async () => {
            const server = await open();
            const admin = await server.bootstrapAdministrator();
            const sam = await server.member(admin, "sam@example.test");
            const kim = await server.member(admin, "kim@example.test");
            const udid = nextUdid();
            await enroll(server, kim, { udid });

            expect(await enroll(server, sam, { udid })).toBe("/?enrollment=taken");
            expect((await myDevices(sam)).items).toEqual([]);
            expect((await myDevices(kim)).items).toHaveLength(1);
        });

        it("holds each member to the server's device limit", async () => {
            const server = await open({ variables: { PKG_SERVER_DEVICE_LIMIT: "1" } });
            const admin = await server.bootstrapAdministrator();
            const sam = await server.member(admin, "sam@example.test");
            const first = await startEnrollment(sam);
            const second = await startEnrollment(sam);
            const answerTo = async (enrollment: typeof first) =>
                returnedTo(
                    await answer(
                        server,
                        buildDeviceResponse({
                            udid: nextUdid(),
                            challenge: await profileChallenge(sam, enrollment),
                        }),
                    ),
                );

            expect(await answerTo(first)).toBe("/?enrollment=received");
            expect(await answerTo(second)).toBe("/?enrollment=limit-reached");
            const refused = await sam.browser.post("/api/me/device-enrollments");
            expect(refused.status).toBe(409);
            expect(await refused.json()).toMatchObject({ code: "device.limit-reached" });
            expect((await myDevices(sam)).limit).toBe(1);
        });

        it("enrolls only iPhones, iPads and iPod touches", async () => {
            const server = await open();
            const admin = await server.bootstrapAdministrator();
            const sam = await server.member(admin, "sam@example.test");
            expect(await enroll(server, sam, { udid: nextUdid(), product: "AppleTV14,1" })).toBe(
                "/?enrollment=unsupported",
            );
            expect(await enroll(server, sam, { udid: nextUdid(), product: "iPad16,3" })).toBe(
                "/?enrollment=received",
            );
        });

        it("refuses a body that is not a device's answer, and one that is too large", async () => {
            const server = await open({ limits: { deviceResponseMaxBytes: 2048 } });
            for (const body of [
                new TextEncoder().encode("not a property list"),
                expandingBinaryPlist(),
                xmlPlist({ UDID: nextUdid(), PRODUCT: "iPhone17,1" }),
                buildDeviceResponse({ udid: "not-a-udid", challenge: "abc" }),
            ]) {
                const refused = await answer(server, body);
                expect(refused.status).toBe(400);
                expect(await refused.json()).toMatchObject({ code: "enrollment.malformed" });
            }
            const large = await answer(server, new Uint8Array(4096));
            expect(large.status).toBe(413);
            expect(await large.json()).toMatchObject({ code: "request.too-large" });
        });
    });

    myDeviceCases(open);
    deviceAdministrationCases(open);
}
