import { describe, expect, it } from "vitest";

import type { OpenServer } from "../index";
import type { Client, SignedIn } from "../server";

import { PKG_BUNDLE_ID, PKG_TEAM_ID } from "../harness";
import { publish } from "../publishing";
import { expectStatus, json } from "../server";

// `pkg-` and the SHA-256 of each bundle identifier, worked out apart from the server.
const pkgScheme = "pkg-a752fe98f65ee65275ebddab416cd05286d64c31f810df176aabcb55dafca7bf";
const boxieScheme = "pkg-fe200b850034a808c981e0c0c9b2293efc64053cf4e66c20cfc0dacfe241f94f";
const alphaScheme = "pkg-8901b58e4bdac4632a3d39f39c03d6faa2cc36cb5c19843f834cbea19b4279d9";
const zuluScheme = "pkg-30beab6fa11355fc00f67e898df26440463e88ab20103ab120f26d17fd2f5db7";

const pkg = { teamId: PKG_TEAM_ID, bundleId: PKG_BUNDLE_ID, name: "pkg" };
const path = "/api/publishing/presence-schemes";

type PresenceSchemeList = { pkgScheme: string; schemes: string[] };

async function schemeList(caller: Client): Promise<PresenceSchemeList> {
    const response = await caller.get(path);
    expectStatus(response, 200);
    return json<PresenceSchemeList>(response);
}

async function problemCode(response: Response): Promise<[number, string]> {
    return [response.status, (await json<{ code: string }>(response)).code];
}

async function automationSecret(admin: SignedIn, appIds?: string[]): Promise<string> {
    const created = await admin.browser.post("/api/automation-credentials", {
        name: "pkg builds",
        ...(appIds === undefined ? {} : { appIds }),
    });
    expectStatus(created, 201);
    return (await json<{ secret: string }>(created)).secret;
}

export function presenceSchemeCases(open: OpenServer): void {
    describe("presence schemes", () => {
        it("answers pkg's own scheme and nothing else on a server without apps", async () => {
            const server = await open();
            const admin = await server.bootstrapAdministrator();
            expect(await schemeList(admin.browser)).toEqual({ pkgScheme, schemes: [] });
        });

        it("lists the apps' schemes in catalog order, by name", async () => {
            const server = await open();
            const admin = await server.bootstrapAdministrator();
            await publish(admin.browser, {
                bundleId: "com.example.zulu",
                name: "Zulu",
                urlSchemes: [[zuluScheme]],
            });
            await publish(admin.browser, {
                bundleId: "com.example.alpha",
                name: "Alpha",
                urlSchemes: [[alphaScheme]],
            });
            expect((await schemeList(admin.browser)).schemes).toEqual([alphaScheme, zuluScheme]);
        });

        it("lists a scheme that apps of two teams share once", async () => {
            const server = await open();
            const admin = await server.bootstrapAdministrator();
            await publish(admin.browser, { urlSchemes: [[boxieScheme]] });
            await publish(admin.browser, {
                teamId: "OTHERTEAM1",
                name: "Boxie Two",
                urlSchemes: [[boxieScheme]],
            });
            expect((await schemeList(admin.browser)).schemes).toEqual([boxieScheme]);
        });

        it("leaves out an app whose current build does not register its scheme", async () => {
            const server = await open();
            const admin = await server.bootstrapAdministrator();
            await publish(admin.browser, { urlSchemes: [[boxieScheme]] });
            await publish(admin.browser, { build: "2" });
            expect((await schemeList(admin.browser)).schemes).toEqual([]);
        });

        it("leaves out an app without a current build", async () => {
            const server = await open();
            const admin = await server.bootstrapAdministrator();
            const published = await publish(admin.browser, { urlSchemes: [[boxieScheme]] });
            expectStatus(
                await admin.browser.post(`/api/artifacts/${published.artifact.id}/withdrawal`),
                200,
            );
            expect((await schemeList(admin.browser)).schemes).toEqual([]);
        });

        it("lists pkg's own scheme among the others only when pkg's current build registers it", async () => {
            const server = await open();
            const admin = await server.bootstrapAdministrator();
            await publish(admin.browser, pkg);
            expect(await schemeList(admin.browser)).toEqual({ pkgScheme, schemes: [] });
            await publish(admin.browser, { ...pkg, build: "2", urlSchemes: [[pkgScheme]] });
            expect(await schemeList(admin.browser)).toEqual({ pkgScheme, schemes: [pkgScheme] });
        });

        it("answers an automation credential for any app", async () => {
            const server = await open();
            const admin = await server.bootstrapAdministrator();
            await publish(admin.browser, { urlSchemes: [[boxieScheme]] });
            const automation = server.bearer(await automationSecret(admin));
            expect(await schemeList(automation)).toEqual({ pkgScheme, schemes: [boxieScheme] });
        });

        it("answers a credential restricted to apps that include pkg with every app's scheme", async () => {
            const server = await open();
            const admin = await server.bootstrapAdministrator();
            const pkgApp = await publish(admin.browser, pkg);
            await publish(admin.browser, { urlSchemes: [[boxieScheme]] });
            const automation = server.bearer(await automationSecret(admin, [pkgApp.app.id]));
            expect(await schemeList(automation)).toEqual({ pkgScheme, schemes: [boxieScheme] });
        });

        it("refuses a credential restricted to other apps", async () => {
            const server = await open();
            const admin = await server.bootstrapAdministrator();
            await publish(admin.browser, pkg);
            const boxie = await publish(admin.browser, { urlSchemes: [[boxieScheme]] });
            const automation = server.bearer(await automationSecret(admin, [boxie.app.id]));
            expect(await problemCode(await automation.get(path))).toEqual([
                403,
                "publication.app-not-in-scope",
            ]);
        });

        it("refuses every restricted credential while the server has no pkg app", async () => {
            const server = await open();
            const admin = await server.bootstrapAdministrator();
            const boxie = await publish(admin.browser, { urlSchemes: [[boxieScheme]] });
            const automation = server.bearer(await automationSecret(admin, [boxie.app.id]));
            expect(await problemCode(await automation.get(path))).toEqual([
                403,
                "publication.app-not-in-scope",
            ]);
        });

        it("refuses a member who is not an administrator", async () => {
            const server = await open();
            const admin = await server.bootstrapAdministrator();
            const member = await server.member(admin, "member@example.test");
            expect(await problemCode(await member.browser.get(path))).toEqual([
                403,
                "auth.forbidden",
            ]);
        });

        it("refuses a caller without a credential", async () => {
            const server = await open();
            expect((await server.anonymous().get(path)).status).toBe(401);
        });

        it("shows an app's current scheme and whether every release has it", async () => {
            const server = await open();
            const admin = await server.bootstrapAdministrator();
            const member = await server.member(admin, "member@example.test");
            await publish(admin.browser);
            const published = await publish(admin.browser, {
                build: "2",
                urlSchemes: [[boxieScheme]],
            });
            const app = await json<Record<string, unknown>>(
                await member.browser.get(`/api/apps/${published.app.id}`),
            );
            expect(app).toMatchObject({
                presenceScheme: boxieScheme,
                allReleasesHavePresenceScheme: false,
            });
        });

        it("shows when a build was inspected and whether it registers the scheme", async () => {
            const server = await open();
            const admin = await server.bootstrapAdministrator();
            const member = await server.member(admin, "member@example.test");
            const without = await publish(admin.browser);
            const withScheme = await publish(admin.browser, {
                build: "2",
                urlSchemes: [[boxieScheme]],
            });
            const artifact = async (id: string) =>
                json<Record<string, unknown>>(await member.browser.get(`/api/artifacts/${id}`));
            const [first, second] = [
                await artifact(without.artifact.id),
                await artifact(withScheme.artifact.id),
            ];
            expect(first).toMatchObject({ presenceScheme: null });
            expect(second).toMatchObject({ presenceScheme: boxieScheme });
            for (const inspected of [first, second]) {
                expect(inspected.presenceSchemeInspectedAt).toBe(inspected.publishedAt);
            }
        });
    });
}
