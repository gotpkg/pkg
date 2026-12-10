import { AppleDeveloperError, drainDeviceRegistrations } from "@gotpkg/server-core";
import { appleDevices, artifacts } from "@gotpkg/server-core/db";
import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";

import type { OpenServer } from "../index";
import type { TestServer } from "../server";

import { PKG_TEAM_ID } from "../harness";
import { APP_TEAM, publish } from "../publishing";
import { expectStatus, json } from "../server";

const SAM_PHONE = "00008110-000A1B2C3D4E5F6A";
const XCODE_PHONE = "00008110-0000000000000003";
const UNKNOWN_PHONE = "00008110-0000000000000009";
const APP = "com.example.boxie";
const WIDGET = "com.example.boxie.widget";
const YEAR = 365 * 24 * 60 * 60 * 1000;

interface AppProvisioning {
    app: { id: string; teamId: string; bundleId: string; name: string };
    artifact: { id: string; sha256: string };
    missingDevices: { id: string; udid: string; label: string; member: unknown }[];
}

/**
 * A server with a member, Sam, whose iPhone an administrator recorded, and two apps of the pkg
 * team: Boxie, with a widget extension, whose build covers only the operator's own Xcode device,
 * and Covered, whose build covers Sam's iPhone.
 */
async function provisioningServer(open: OpenServer, appleConfigured = true) {
    const server = await open({ appleConfigured });
    const admin = await server.bootstrapAdministrator();
    const sam = await server.member(admin, "sam@example.test", "member", "Sam");
    const boxie = await publish(admin.browser, {
        teamId: PKG_TEAM_ID,
        devices: [XCODE_PHONE],
        extensions: [{ bundleId: WIDGET, devices: [XCODE_PHONE] }],
    });
    const covered = await publish(admin.browser, {
        teamId: PKG_TEAM_ID,
        bundleId: "com.example.covered",
        name: "Covered",
        devices: [SAM_PHONE.toLowerCase()],
    });
    const recorded = await admin.browser.post("/api/devices", {
        email: "sam@example.test",
        udid: SAM_PHONE,
        label: "Sam's iPhone",
    });
    expectStatus(recorded, 201);
    const { id: deviceId } = await json<{ id: string }>(recorded);
    return { server, admin, sam, boxie, covered, deviceId };
}

async function problem(response: Response) {
    const body = await json<{ code: string; detail?: string }>(response);
    return { status: response.status, code: body.code, detail: body.detail };
}

/** A team with the build's App IDs and certificates, where the operator added a device in Xcode. */
function seedTeam(server: TestServer) {
    const { apple } = server.harness;
    apple.addDevice(XCODE_PHONE);
    apple.addDevice(UNKNOWN_PHONE);
    apple.bundleIds.set(APP, "BND_APP");
    apple.bundleIds.set(WIDGET, "BND_WIDGET");
    const expirationDate = new Date(server.harness.clock.now().getTime() + YEAR);
    apple.certificates.push(
        { id: "CER_DEV", serialNumber: "0A", certificateType: "DEVELOPMENT", expirationDate },
        { id: "CER_DIST", serialNumber: "0B", certificateType: "DISTRIBUTION", expirationDate },
    );
}

/** As for a build published before the server read its certificates: any of its kind will do. */
async function forgetCertificates(server: TestServer, artifactId: string) {
    await server.harness.context.persistence.db
        .update(artifacts)
        .set({ signingCertificates: null })
        .where(eq(artifacts.id, artifactId));
}

export function provisioningCases(open: OpenServer): void {
    describe("provisioning", () => {
        it("lists the pkg team's builds that miss an enabled device, and reads one app", async () => {
            const { server, admin, sam, boxie, covered, deviceId } = await provisioningServer(open);
            const elsewhere = await publish(admin.browser, {
                bundleId: "com.example.elsewhere",
                name: "Elsewhere",
            });
            const pending = async () =>
                json<{ items: AppProvisioning[] }>(
                    await admin.browser.get("/api/provisioning/pending"),
                );
            expect((await pending()).items).toEqual([]);

            await drainDeviceRegistrations(server.harness.context);

            expect((await pending()).items).toEqual([
                {
                    app: { id: boxie.app.id, teamId: PKG_TEAM_ID, bundleId: APP, name: "Boxie" },
                    artifact: expect.objectContaining({
                        id: boxie.artifact.id,
                        version: "1.0",
                        build: "1",
                        sha256: boxie.artifact.sha256,
                        size: boxie.artifact.size,
                        signingMode: "development",
                    }),
                    missingDevices: [
                        {
                            id: deviceId,
                            udid: SAM_PHONE,
                            label: "Sam's iPhone",
                            member: { memberId: sam.memberId, name: "Sam", email: sam.email },
                        },
                    ],
                },
            ]);
            const read = async (appId: string) =>
                json<AppProvisioning>(await admin.browser.get(`/api/apps/${appId}/provisioning`));
            expect((await read(covered.app.id)).missingDevices).toEqual([]);
            const other = await read(elsewhere.app.id);
            expect(other.app.teamId).toBe(APP_TEAM);
            expect(other.missingDevices).toEqual([]);
            expect(
                await problem(await admin.browser.get("/api/apps/app_none/provisioning")),
            ).toMatchObject({
                status: 404,
                code: "app.not-found",
            });
            expect((await sam.browser.get("/api/provisioning/pending")).status).toBe(403);
        });

        it("shows an automation credential restricted to some apps only those apps", async () => {
            const { server, admin, boxie, covered } = await provisioningServer(open);
            await drainDeviceRegistrations(server.harness.context);
            const created = await admin.browser.post("/api/automation-credentials", {
                name: "Covered only",
                appIds: [covered.app.id],
            });
            const automation = server.bearer((await json<{ secret: string }>(created)).secret);

            const pending = await json<{ items: unknown[] }>(
                await automation.get("/api/provisioning/pending"),
            );
            expect(pending.items).toEqual([]);
            expect(
                await problem(await automation.get(`/api/apps/${boxie.app.id}/provisioning`)),
            ).toMatchObject({ status: 403, code: "publication.app-not-in-scope" });
            expect(
                await problem(
                    await automation.post(
                        `/api/artifacts/${boxie.artifact.id}/provisioning-profiles`,
                        { bundleIds: [APP] },
                    ),
                ),
            ).toMatchObject({ status: 403, code: "publication.app-not-in-scope" });
        });

        it("lists nothing missing and generates no profile without an App Store Connect key", async () => {
            const { server, admin, boxie } = await provisioningServer(open, false);
            // A registration the server completed while it still had a key.
            await server.harness.context.persistence.db
                .update(appleDevices)
                .set({ state: "enabled" })
                .where(eq(appleDevices.udid, SAM_PHONE));

            const pending = await json<{ items: unknown[] }>(
                await admin.browser.get("/api/provisioning/pending"),
            );
            expect(pending.items).toEqual([]);
            const read = await json<AppProvisioning>(
                await admin.browser.get(`/api/apps/${boxie.app.id}/provisioning`),
            );
            expect(read.missingDevices).toEqual([]);
            expect(
                await problem(
                    await admin.browser.post(
                        `/api/artifacts/${boxie.artifact.id}/provisioning-profiles`,
                        { bundleIds: [APP] },
                    ),
                ),
            ).toMatchObject({ status: 409, code: "provisioning.unconfigured" });
        });

        it("generates pkg-managed profiles for the app and its extensions, replacing earlier ones", async () => {
            const { server, admin, boxie } = await provisioningServer(open);
            seedTeam(server);
            await drainDeviceRegistrations(server.harness.context);
            await forgetCertificates(server, boxie.artifact.id);
            const generate = () =>
                admin.browser.post(`/api/artifacts/${boxie.artifact.id}/provisioning-profiles`, {
                    bundleIds: [APP, WIDGET],
                });

            const response = await generate();

            expect(response.status).toBe(201);
            const generated = await json<{
                devices: string[];
                profiles: { bundleId: string; name: string; expiresAt: string }[];
            }>(response);
            expect(generated).toMatchObject({
                artifactId: boxie.artifact.id,
                signingMode: "development",
                devices: [SAM_PHONE, XCODE_PHONE].sort(),
            });
            expect(generated.profiles.map(({ bundleId, name }) => [bundleId, name])).toEqual([
                [APP, `pkg-managed development ${APP}`],
                [WIDGET, `pkg-managed development ${WIDGET}`],
            ]);
            expect(generated.profiles[0]?.expiresAt).toBe(
                server.harness.apple.profileExpiration.toISOString(),
            );
            const created = [...server.harness.apple.profiles.values()];
            expect(created.map(profile => [profile.profileType, profile.certificateIds])).toEqual([
                ["IOS_APP_DEVELOPMENT", ["CER_DEV"]],
                ["IOS_APP_DEVELOPMENT", ["CER_DEV"]],
            ]);
            expect(created[0]?.deviceIds).toHaveLength(2);

            expect((await generate()).status).toBe(201);
            expect(server.harness.apple.profiles.size).toBe(2);
        });

        it("refuses profiles for an old build, another team's app, and foreign or unregistered bundle IDs", async () => {
            const { server, admin, sam, boxie } = await provisioningServer(open);
            seedTeam(server);
            server.harness.apple.bundleIds.delete(WIDGET);
            const newer = await publish(admin.browser, {
                teamId: PKG_TEAM_ID,
                build: "2",
                devices: [XCODE_PHONE],
                extensions: [{ bundleId: WIDGET, devices: [XCODE_PHONE] }],
            });
            const elsewhere = await publish(admin.browser, { bundleId: "com.example.elsewhere" });
            const generate = async (
                artifactId: string,
                bundleIds: string[],
                client = admin.browser,
            ) =>
                problem(
                    await client.post(`/api/artifacts/${artifactId}/provisioning-profiles`, {
                        bundleIds,
                    }),
                );

            expect(await generate("art_none", [APP])).toMatchObject({
                status: 404,
                code: "artifact.not-found",
            });
            expect(await generate(boxie.artifact.id, [APP])).toMatchObject({
                status: 409,
                code: "artifact.not-current",
            });
            expect(await generate(elsewhere.artifact.id, ["com.example.elsewhere"])).toMatchObject({
                status: 409,
                code: "provisioning.team-mismatch",
            });
            for (const foreign of ["com.example.boxiex", `${APP}.pro`]) {
                expect(await generate(newer.artifact.id, [APP, foreign])).toMatchObject({
                    status: 422,
                    code: "provisioning.bundle-id-invalid",
                });
            }
            expect(await generate(newer.artifact.id, [APP, WIDGET])).toMatchObject({
                status: 422,
                code: "provisioning.bundle-id-unregistered",
            });
            expect(await generate(newer.artifact.id, [APP], sam.browser)).toMatchObject({
                status: 403,
                code: "auth.forbidden",
            });
            expect(server.harness.apple.calls).not.toContain("createProfile");
        });

        it("answers App Store Connect's failures as unavailable, or refused with its explanation", async () => {
            const { server, admin, boxie } = await provisioningServer(open);
            seedTeam(server);
            await forgetCertificates(server, boxie.artifact.id);
            const { apple } = server.harness;
            apple.fail("listCertificates", new AppleDeveloperError("transient", "Timed out."));
            const refusal =
                "There are no current certificates on this team matching the provided certificate IDs.";
            apple.fail("createProfile", new AppleDeveloperError("permanent", refusal, 409));
            const generate = async () =>
                problem(
                    await admin.browser.post(
                        `/api/artifacts/${boxie.artifact.id}/provisioning-profiles`,
                        { bundleIds: [APP] },
                    ),
                );

            expect(await generate()).toMatchObject({
                status: 503,
                code: "provisioning.apple-unavailable",
            });
            expect(await generate()).toEqual({
                status: 422,
                code: "provisioning.apple-refused",
                detail: refusal,
            });
        });
    });
}
