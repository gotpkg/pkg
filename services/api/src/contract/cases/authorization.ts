import { describe, expect, it } from "vitest";

import type { OpenServer } from "../index";

import { PKG_BUNDLE_ID, PKG_TEAM_ID, PKG_SERVER_ORIGIN } from "../harness";
import { signInNative } from "../oauth";
import { fixtureIpa, publish, sha256Hex, startUpload } from "../publishing";
import { json } from "../server";

const DAY = 24 * 60 * 60 * 1000;

export function authorizationCases(open: OpenServer): void {
    describe("credentials and what they may do", () => {
        it("keeps an update credential to the update protocol", async () => {
            const server = await open();
            const admin = await server.bootstrapAdministrator();
            const native = server.bearer(
                (await signInNative(server, admin.browser, "ios")).accessToken,
            );
            const issued = await native.put("/api/clients/phone/update-credential");
            const { credential } = await json<{ credential: string }>(issued);
            expect(credential.startsWith("pkgu_")).toBe(true);
            const update = server.bearer(credential);
            for (const [method, path] of [
                ["GET", "/api/apps"],
                ["GET", "/api/me"],
                ["GET", "/api/members"],
                ["POST", "/api/uploads"],
                ["PUT", "/api/clients/phone/push-subscription"],
                ["PUT", "/api/clients/phone/update-credential"],
                ["GET", "/api/me/installations"],
            ] as const) {
                const response = await update.request(
                    method,
                    path,
                    method === "GET" ? {} : { json: {} },
                );
                expect(response.status, path).toBe(403);
            }
            const check = await update.post("/api/updates/v1/check", {
                teamId: PKG_TEAM_ID,
                bundleId: PKG_BUNDLE_ID,
                version: "1.0",
                build: "1",
                osVersion: "27.0",
            });
            expect(check.status).toBe(200);
        });

        it("keeps automation credentials to publishing, their apps and their lifetime", async () => {
            const server = await open();
            const admin = await server.bootstrapAdministrator();
            const first = await publish(admin.browser, { bundleId: "com.example.first" });
            const created = await admin.browser.post("/api/automation-credentials", {
                name: "CI",
                expiresInDays: 1,
                appIds: [first.app.id],
            });
            expect(created.status).toBe(201);
            const { secret, credential } = await json<{
                secret: string;
                credential: { id: string };
            }>(created);
            expect(secret.startsWith("pkgp_")).toBe(true);
            const automation = server.bearer(secret);

            await publish(automation, { bundleId: "com.example.first", build: "2" });
            expect((await automation.get("/api/apps")).status).toBe(403);
            expect((await automation.get("/api/me")).status).toBe(403);
            await expect(publish(automation, { bundleId: "com.example.other" })).rejects.toThrow(
                /403/,
            );

            const listed = await admin.browser.get("/api/automation-credentials");
            const page = await json<{ items: { id: string; name: string }[] }>(listed);
            expect(JSON.stringify(page)).not.toContain(secret);

            server.harness.clock.advance(DAY + 1000);
            const expired = await startUpload(automation, fixtureIpa());
            expect(expired.status).toBe(401);
            expect(
                (await admin.browser.delete(`/api/automation-credentials/${credential.id}`)).status,
            ).toBe(204);
        });

        it("lets an unrestricted automation credential publish any app, new ones included", async () => {
            const server = await open();
            const admin = await server.bootstrapAdministrator();
            const created = await admin.browser.post("/api/automation-credentials", {
                name: "Any app",
            });
            expect(created.status).toBe(201);
            const { secret, credential } = await json<{
                secret: string;
                credential: { appIds: string[] | null };
            }>(created);
            expect(credential.appIds).toBeNull();
            const automation = server.bearer(secret);
            const first = await publish(automation, { bundleId: "com.example.one" });
            const second = await publish(automation, { bundleId: "com.example.two" });
            expect(first.outcome).toBe("published");
            expect(second.outcome).toBe("published");
            expect(second.app.id).not.toBe(first.app.id);
        });

        it("refuses a revoked automation credential", async () => {
            const server = await open();
            const admin = await server.bootstrapAdministrator();
            const created = await admin.browser.post("/api/automation-credentials", { name: "CI" });
            const { secret, credential } = await json<{
                secret: string;
                credential: { id: string };
            }>(created);
            expect(
                (await admin.browser.delete(`/api/automation-credentials/${credential.id}`)).status,
            ).toBe(204);
            const response = await server.bearer(secret).post("/api/publishing/preflight", {
                teamId: "APPTEAM123",
                bundleId: "com.example.boxie",
                version: "1",
                build: "1",
            });
            expect(response.status).toBe(401);
        });

        it("lets only administrators publish, withdraw and select builds", async () => {
            const server = await open();
            const admin = await server.bootstrapAdministrator();
            const member = await server.member(admin, "reader@example.test");
            const receipt = await publish(admin.browser);
            const bytes = fixtureIpa({ build: "2" });
            expect(
                (
                    await member.browser.post("/api/uploads", {
                        size: bytes.length,
                        sha256: await sha256Hex(bytes),
                        idempotencyKey: "k",
                    })
                ).status,
            ).toBe(403);
            expect(
                (await member.browser.post(`/api/artifacts/${receipt.artifact.id}/withdrawal`))
                    .status,
            ).toBe(403);
            expect(
                (
                    await member.browser.put(`/api/apps/${receipt.app.id}/current`, {
                        artifactId: receipt.artifact.id,
                        expectedCurrentArtifactId: receipt.artifact.id,
                    })
                ).status,
            ).toBe(403);
            expect(
                (await member.browser.get(`/api/apps/${receipt.app.id}/installations`)).status,
            ).toBe(403);
            expect((await member.browser.get("/api/notifications/failures")).status).toBe(403);
            expect((await member.browser.get("/api/apps")).status).toBe(200);
        });

        it("keeps client operations to tokens issued to pkg-ios", async () => {
            const server = await open();
            const admin = await server.bootstrapAdministrator();
            const cli = server.bearer(
                (await signInNative(server, admin.browser, "cli")).accessToken,
            );
            expect((await cli.get("/api/apps")).status).toBe(200);
            expect((await cli.put("/api/clients/laptop/update-credential")).status).toBe(403);
            expect((await admin.browser.put("/api/clients/laptop/update-credential")).status).toBe(
                403,
            );
        });

        it("refuses unsafe cross-origin browser requests", async () => {
            const server = await open();
            const admin = await server.bootstrapAdministrator();
            const forged = await server.fetch(
                new Request(`${PKG_SERVER_ORIGIN}/api/auth/sign-out`, {
                    method: "POST",
                    headers: {
                        Origin: "https://evil.example",
                        "Sec-Fetch-Site": "cross-site",
                        "Content-Type": "application/x-www-form-urlencoded",
                        Cookie: admin.browser.cookieHeader(),
                    },
                    body: "",
                }),
            );
            expect(forged.status).toBe(403);
            expect((await admin.browser.get("/api/me")).status).toBe(200);
        });
    });
}
