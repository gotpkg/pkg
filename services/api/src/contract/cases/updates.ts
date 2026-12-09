import { runMaintenance } from "@gotpkg/server-core";
import { describe, expect, it } from "vitest";

import type { OpenServer } from "../index";
import type { Client, SignedIn, TestServer } from "../server";

import { PKG_TEAM_ID } from "../harness";
import { signInNative } from "../oauth";
import { publish } from "../publishing";
import { json } from "../server";

const DAY = 24 * 60 * 60 * 1000;
const SAMPLE = { teamId: PKG_TEAM_ID, bundleId: "dev.gotpkg.sample", name: "Sample" };

async function updateCredential(
    server: TestServer,
    member: SignedIn,
    installation = "phone",
): Promise<{ native: Client; credential: string }> {
    const native = server.bearer((await signInNative(server, member.browser, "ios")).accessToken);
    const response = await native.put(`/api/clients/${installation}/update-credential`);
    expect(response.status).toBe(200);
    const issued = await json<{ credential: string; origin: string; protocolVersion: number }>(
        response,
    );
    expect(issued.protocolVersion).toBe(1);
    return { native, credential: issued.credential };
}

function check(
    client: Client,
    version: string,
    build: string,
    osVersion = "27.0",
    bundleId = SAMPLE.bundleId,
    teamId = PKG_TEAM_ID,
) {
    return client.post("/api/updates/v1/check", { teamId, bundleId, version, build, osVersion });
}

export function updateCases(open: OpenServer): void {
    describe("update protocol", () => {
        it("offers the newer current build without any URL", async () => {
            const server = await open();
            const admin = await server.bootstrapAdministrator();
            const { credential } = await updateCredential(server, admin);
            const sdk = server.bearer(credential);
            expect(await (await check(sdk, "1.0", "1")).json()).toMatchObject({
                outcome: "unknown-app",
                release: null,
                reason: null,
            });

            const first = await publish(admin.browser, { ...SAMPLE, version: "1.0", build: "1" });
            const second = await publish(admin.browser, {
                ...SAMPLE,
                version: "1.0",
                build: "2",
                minimumOS: "17.0",
            });
            const response = await check(sdk, "1.0", "1");
            expect(response.status).toBe(200);
            const text = await response.text();
            expect(text.length).toBeLessThan(256 * 1024);
            expect(text).not.toContain("http");
            expect(JSON.parse(text)).toMatchObject({
                outcome: "available",
                runningBuildWithdrawn: false,
                reason: null,
                release: {
                    artifactId: second.artifact.id,
                    version: "1.0",
                    build: "2",
                    minimumOS: "17.0",
                },
            });
            expect(await (await check(sdk, "1.0", "2")).json()).toMatchObject({
                outcome: "up-to-date",
                release: null,
            });
            expect(await (await check(sdk, "1.0", "1", "16.4")).json()).toMatchObject({
                outcome: "unavailable",
                reason: "requires-newer-os",
            });

            await admin.browser.post(`/api/artifacts/${first.artifact.id}/withdrawal`);
            expect(await (await check(sdk, "1.0", "1")).json()).toMatchObject({
                runningBuildWithdrawn: true,
            });
        });

        it("grants installation only of the current build of a pkg-team app", async () => {
            const server = await open();
            const admin = await server.bootstrapAdministrator();
            const { credential } = await updateCredential(server, admin);
            const sdk = server.bearer(credential);
            const first = await publish(admin.browser, { ...SAMPLE, build: "1" });
            const second = await publish(admin.browser, { ...SAMPLE, build: "2" });
            const other = await publish(admin.browser, { bundleId: "com.example.other" });

            const granted = await sdk.post("/api/updates/v1/grants", {
                ...SAMPLE,
                artifactId: second.artifact.id,
            });
            expect(granted.status).toBe(201);
            const grant = await json<{ itmsServicesUrl: string; expiresAt: string }>(granted);
            expect(
                grant.itmsServicesUrl.startsWith("itms-services://?action=download-manifest&url="),
            ).toBe(true);

            const stale = await sdk.post("/api/updates/v1/grants", {
                ...SAMPLE,
                artifactId: first.artifact.id,
            });
            expect(stale.status).toBe(409);
            expect(await stale.json()).toMatchObject({ code: "update.offer-stale" });

            const foreign = await sdk.post("/api/updates/v1/grants", {
                teamId: other.app.teamId,
                bundleId: other.app.bundleId,
                artifactId: other.artifact.id,
            });
            expect(foreign.status).toBe(403);
            expect(await foreign.json()).toMatchObject({ code: "update.team-mismatch" });
            const foreignCheck = await check(
                sdk,
                "1",
                "1",
                "27.0",
                other.app.bundleId,
                other.app.teamId,
            );
            expect(foreignCheck.status).toBe(403);
        });

        it("keeps a rotated credential for at most a day, and ends credentials on revocation and expiry", async () => {
            const server = await open();
            const admin = await server.bootstrapAdministrator();
            const { native, credential: old } = await updateCredential(server, admin);
            const rotated = await native.put("/api/clients/phone/update-credential");
            const { credential: current } = await json<{ credential: string }>(rotated);
            expect(current).not.toBe(old);
            expect((await check(server.bearer(old), "1", "1")).status).toBe(200);
            server.harness.clock.advance(DAY + 1000);
            const late = await check(server.bearer(old), "1", "1");
            expect(late.status).toBe(401);
            expect((await check(server.bearer(current), "1", "1")).status).toBe(200);

            server.harness.clock.advance(30 * DAY);
            const expired = await check(server.bearer(current), "1", "1");
            expect(expired.status).toBe(401);
            expect(await expired.json()).toMatchObject({ code: "update.credential-expired" });

            // The access token expired with the clock too; pkg signs in again.
            const signedIn = server.bearer(
                (await signInNative(server, admin.browser, "ios")).accessToken,
            );
            const fresh = await signedIn.put("/api/clients/phone/update-credential");
            const { credential: renewed } = await json<{ credential: string }>(fresh);
            expect((await signedIn.delete("/api/clients/phone/update-credential")).status).toBe(
                204,
            );
            const revoked = await check(server.bearer(renewed), "1", "1");
            expect(revoked.status).toBe(401);
            expect(await revoked.json()).toMatchObject({ code: "update.credential-revoked" });
        });

        it("revokes a credential found from an earlier installation, and everything on logout", async () => {
            const server = await open();
            const admin = await server.bootstrapAdministrator();
            const { native, credential } = await updateCredential(server, admin, "old-install");
            const found = await native.post("/api/update-credentials/revocation", { credential });
            expect(found.status).toBe(204);
            expect((await check(server.bearer(credential), "1", "1")).status).toBe(401);

            const { native: phone, credential: second } = await updateCredential(
                server,
                admin,
                "phone",
            );
            expect((await phone.delete("/api/clients/phone")).status).toBe(204);
            expect((await check(server.bearer(second), "1", "1")).status).toBe(401);
            const missing = await server.anonymous().post("/api/updates/v1/check", {});
            expect(missing.status).toBe(401);
            expect(await missing.json()).toMatchObject({ code: "update.credential-missing" });
        });

        it("rate limits each credential with Retry-After", async () => {
            const server = await open({ updateRateLimit: { windowMs: 60_000, max: 2 } });
            const admin = await server.bootstrapAdministrator();
            const { credential } = await updateCredential(server, admin);
            const sdk = server.bearer(credential);
            expect((await check(sdk, "1", "1")).status).toBe(200);
            expect((await check(sdk, "1", "1")).status).toBe(200);
            const limited = await check(sdk, "1", "1");
            expect(limited.status).toBe(429);
            expect(Number(limited.headers.get("Retry-After"))).toBeGreaterThan(0);
            server.harness.clock.advance(61_000);
            expect((await check(sdk, "1", "1")).status).toBe(200);
        });

        it("records launch reports for the member, shows them, and deletes them after 180 days", async () => {
            const server = await open();
            const admin = await server.bootstrapAdministrator();
            const receipt = await publish(admin.browser, { ...SAMPLE, build: "2" });
            const { credential } = await updateCredential(server, admin);
            const sdk = server.bearer(credential);
            const report = {
                installationId: "install-1",
                teamId: SAMPLE.teamId,
                bundleId: SAMPLE.bundleId,
                version: "1.0",
                build: "1",
                osVersion: "27.0",
            };
            expect((await sdk.post("/api/updates/v1/launch-reports", report)).status).toBe(204);

            const mine = await json<{
                items: { id: string; build: string; updateAvailable: boolean }[];
            }>(await admin.browser.get("/api/me/installations"));
            expect(mine.items).toEqual([
                expect.objectContaining({ build: "1", updateAvailable: true }),
            ]);
            const app = await json<{ caller: { updateAvailable: boolean } }>(
                await admin.browser.get(`/api/apps/${receipt.app.id}`),
            );
            expect(app.caller.updateAvailable).toBe(true);
            const forApp = await json<{ items: unknown[] }>(
                await admin.browser.get(`/api/apps/${receipt.app.id}/installations`),
            );
            expect(forApp.items).toHaveLength(1);

            server.harness.clock.advance(181 * DAY);
            await runMaintenance(server.harness.context);
            const after = await json<{ items: unknown[] }>(
                await admin.browser.get("/api/me/installations"),
            );
            expect(after.items).toHaveLength(0);
        });
    });
}
