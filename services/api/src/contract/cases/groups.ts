import { describe, expect, it } from "vitest";

import type { OpenServer } from "../index";
import type { SignedIn, TestServer } from "../server";

import { PKG_BUNDLE_ID, PKG_TEAM_ID } from "../harness";
import { publish, uploadAll, fixtureIpa, publication } from "../publishing";
import { json, tokenFromUrl } from "../server";

type GroupReference = { id: string; name: string; builtIn: boolean };
type Group = GroupReference & { description: string | null; memberCount: number; appCount: number };
type App = { id: string; groups: GroupReference[] | null };

async function createGroup(admin: SignedIn, name: string): Promise<Group> {
    const response = await admin.browser.post("/api/groups", { name });
    expect(response.status).toBe(201);
    return json<Group>(response);
}

/** An administrator, Sam inside "Beta Testers", Alex outside it, and Boxie restricted to it. */
async function restricted(server: TestServer) {
    const admin = await server.bootstrapAdministrator();
    const beta = await createGroup(admin, "Beta Testers");
    const invited = await admin.browser.put(
        `/api/members/${encodeURIComponent("sam@example.test")}`,
        {
            delivery: "link",
            groupIds: [beta.id],
        },
    );
    expect(invited.status).toBe(200);
    const receipt = await json<{ invitationUrl: string; member: { groups: GroupReference[] } }>(
        invited,
    );
    expect(receipt.member.groups).toEqual([{ id: beta.id, name: "Beta Testers", builtIn: false }]);
    const insider = await server.join(server.browser(), tokenFromUrl(receipt.invitationUrl), "Sam");
    const outsider = await server.member(admin, "alex@example.test");
    const boxie = await publish(admin.browser);
    const restricting = await admin.browser.put(`/api/apps/${boxie.app.id}/groups`, {
        groupIds: [beta.id],
    });
    expect(restricting.status).toBe(200);
    return { admin, beta, insider, outsider, boxie };
}

export function groupCases(open: OpenServer): void {
    describe("groups and app access", () => {
        it("lets administrators manage groups, All members first and never changed", async () => {
            const server = await open();
            const admin = await server.bootstrapAdministrator();
            const member = await server.member(admin, "viewer@example.test");
            const family = await createGroup(admin, "Family");
            const duplicate = await admin.browser.post("/api/groups", { name: " FAMILY " });
            expect(duplicate.status).toBe(409);
            expect(await duplicate.json()).toMatchObject({ code: "group.name-taken" });

            const listed = await json<{ items: Group[]; nextCursor: string | null }>(
                await admin.browser.get("/api/groups"),
            );
            expect(
                listed.items.map(group => [group.name, group.builtIn, group.memberCount]),
            ).toEqual([
                ["All members", true, 2],
                ["Family", false, 0],
            ]);
            const renamed = await admin.browser.patch(`/api/groups/${family.id}`, {
                name: "Kin",
                description: "Close family",
            });
            expect(await json<Group>(renamed)).toMatchObject({
                name: "Kin",
                description: "Close family",
            });
            for (const response of [
                await admin.browser.patch("/api/groups/all-members", { name: "Everyone" }),
                await admin.browser.delete("/api/groups/all-members"),
                await admin.browser.put("/api/groups/all-members/members/viewer%40example.test"),
            ]) {
                expect(response.status).toBe(409);
                expect(await response.json()).toMatchObject({ code: "group.built-in" });
            }
            expect((await member.browser.get("/api/groups")).status).toBe(403);
            expect((await member.browser.post("/api/groups", { name: "Mine" })).status).toBe(403);
            expect((await admin.browser.get("/api/groups/grp_missing")).status).toBe(404);

            const added = await admin.browser.put(
                `/api/groups/${family.id}/members/${encodeURIComponent("viewer@example.test")}`,
            );
            expect(added.status).toBe(200);
            const members = await json<{ items: { email: string }[] }>(
                await admin.browser.get(`/api/groups/${family.id}/members`),
            );
            expect(members.items.map(entry => entry.email)).toEqual(["viewer@example.test"]);
            const unlisted = await admin.browser.put(
                `/api/groups/${family.id}/members/${encodeURIComponent("nobody@example.test")}`,
            );
            expect(unlisted.status).toBe(404);
        });

        it("hides a restricted app from members outside its groups, as if it did not exist", async () => {
            const server = await open();
            const { admin, beta, insider, outsider, boxie } = await restricted(server);
            const appId = boxie.app.id;
            const artifactId = boxie.artifact.id;
            const outside = await json<{ items: App[] }>(await outsider.browser.get("/api/apps"));
            expect(outside.items).toEqual([]);
            for (const path of [
                `/api/apps/${appId}`,
                `/api/apps/${appId}/releases`,
                `/api/apps/${appId}/artwork`,
                `/api/artifacts/${artifactId}`,
            ]) {
                const missing = await outsider.browser.get(path);
                expect(missing.status, path).toBe(404);
            }
            const grant = await outsider.browser.post(
                `/api/artifacts/${artifactId}/installation-grants`,
            );
            expect(grant.status).toBe(404);
            expect(await grant.json()).toMatchObject({ code: "artifact.not-found" });

            const inside = await json<{ items: App[] }>(await insider.browser.get("/api/apps"));
            expect(inside.items.map(app => [app.id, app.groups])).toEqual([[appId, null]]);
            const asAdmin = await json<App>(await admin.browser.get(`/api/apps/${appId}`));
            expect(asAdmin.groups).toEqual([{ id: beta.id, name: "Beta Testers", builtIn: false }]);
        });

        it("stops a download link at once when its member leaves the app's groups", async () => {
            const server = await open();
            const { admin, beta, insider, boxie } = await restricted(server);
            const granted = await insider.browser.post(
                `/api/artifacts/${boxie.artifact.id}/installation-grants`,
            );
            expect(granted.status).toBe(201);
            const manifest = new URL((await json<{ manifestUrl: string }>(granted)).manifestUrl)
                .pathname;
            const installer = server.anonymous();
            expect((await installer.get(manifest)).status).toBe(200);
            const removed = await admin.browser.delete(
                `/api/groups/${beta.id}/members/${encodeURIComponent(insider.email)}`,
            );
            expect(removed.status).toBe(200);
            const revoked = await installer.get(manifest);
            expect(revoked.status).toBe(403);
            expect(await revoked.json()).toMatchObject({ code: "download.revoked" });
        });

        it("leaves an app to administrators when its only group is deleted", async () => {
            const server = await open();
            const { admin, beta, insider, boxie } = await restricted(server);
            const deleted = await admin.browser.delete(`/api/groups/${beta.id}`);
            expect(await json<{ apps: unknown[] }>(deleted)).toEqual({
                group: { id: beta.id, name: "Beta Testers", builtIn: false },
                apps: [{ id: boxie.app.id, name: "Boxie", soleGroup: true }],
            });
            expect((await insider.browser.get(`/api/apps/${boxie.app.id}`)).status).toBe(404);
            const asAdmin = await json<App>(await admin.browser.get(`/api/apps/${boxie.app.id}`));
            expect(asAdmin.groups).toEqual([]);
        });

        it("changes an address's groups, and access follows on the next request", async () => {
            const server = await open();
            const { admin, beta, outsider, boxie } = await restricted(server);
            const patched = await admin.browser.patch(
                `/api/members/${encodeURIComponent(outsider.email)}`,
                { groupIds: [beta.id] },
            );
            expect(patched.status).toBe(200);
            expect((await outsider.browser.get(`/api/apps/${boxie.app.id}`)).status).toBe(200);
            const unknown = await admin.browser.patch(
                `/api/members/${encodeURIComponent(outsider.email)}`,
                { groupIds: ["grp_missing"] },
            );
            expect(unknown.status).toBe(422);
            expect(await unknown.json()).toMatchObject({ code: "group.unknown" });
        });

        it("accepts as many groups in one request as the document allows", async () => {
            const server = await open();
            const admin = await server.bootstrapAdministrator();
            const member = await server.member(admin, "many@example.test");
            const groupIds: string[] = [];
            for (let index = 0; index < 100; index++) {
                groupIds.push((await createGroup(admin, `Group ${index}`)).id);
            }
            const address = encodeURIComponent(member.email);
            const replaced = await admin.browser.patch(`/api/members/${address}`, { groupIds });
            expect(replaced.status).toBe(200);
            const invited = await admin.browser.put("/api/members/new%40example.test", {
                delivery: "link",
                groupIds,
            });
            expect(invited.status).toBe(200);
            const boxie = await publish(admin.browser);
            const assigned = await admin.browser.put(`/api/apps/${boxie.app.id}/groups`, {
                groupIds,
            });
            expect(assigned.status).toBe(200);
            expect((await json<App>(assigned)).groups).toHaveLength(100);
            const fresh = await publish(
                admin.browser,
                { bundleId: "com.example.fresh", name: "Fresh" },
                { groupIds },
            );
            expect(fresh.outcome).toBe("published");
        });

        it("keeps All members on pkg and lets only new apps choose groups when published", async () => {
            const server = await open();
            const admin = await server.bootstrapAdministrator();
            const beta = await createGroup(admin, "Beta Testers");
            const pkg = await publish(admin.browser, {
                teamId: PKG_TEAM_ID,
                bundleId: PKG_BUNDLE_ID,
            });
            const narrowed = await admin.browser.put(`/api/apps/${pkg.app.id}/groups`, {
                groupIds: [beta.id],
            });
            expect(narrowed.status).toBe(409);
            expect(await narrowed.json()).toMatchObject({ code: "app.all-members-required" });

            const fresh = await publish(
                admin.browser,
                { bundleId: "com.example.fresh", name: "Fresh" },
                { groupIds: [beta.id] },
            );
            const created = await json<App>(await admin.browser.get(`/api/apps/${fresh.app.id}`));
            expect(created.groups?.map(group => group.id)).toEqual([beta.id]);

            const upload = await uploadAll(
                admin.browser,
                fixtureIpa({ bundleId: "com.example.fresh", name: "Fresh", build: "2" }),
            );
            const again = await publication(admin.browser, upload.id, {
                expectedCurrentArtifactId: fresh.artifact.id,
                groupIds: [beta.id],
            });
            expect(again.status).toBe(409);
            expect(await again.json()).toMatchObject({ code: "publication.existing-app-groups" });
        });

        it("refuses All members combined with a custom group, for an app and a first publication", async () => {
            const server = await open();
            const admin = await server.bootstrapAdministrator();
            const beta = await createGroup(admin, "Beta Testers");
            const boxie = await publish(admin.browser);
            const combined = await admin.browser.put(`/api/apps/${boxie.app.id}/groups`, {
                groupIds: ["all-members", beta.id],
            });
            expect(combined.status).toBe(422);
            expect(await combined.json()).toMatchObject({ code: "app.all-members-combined" });
            const kept = await json<App>(await admin.browser.get(`/api/apps/${boxie.app.id}`));
            expect(kept.groups?.map(group => group.id)).toEqual(["all-members"]);

            const upload = await uploadAll(
                admin.browser,
                fixtureIpa({ bundleId: "com.example.fresh", name: "Fresh" }),
            );
            const refused = await publication(admin.browser, upload.id, {
                expectedCurrentArtifactId: null,
                groupIds: [beta.id, "all-members"],
            });
            expect(refused.status).toBe(422);
            expect(await refused.json()).toMatchObject({ code: "app.all-members-combined" });
        });
    });
}
