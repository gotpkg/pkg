import fc from "fast-check";
import { describe, expect, it } from "vitest";

import { type TestContext, testContext } from "../../test/context";
import { seedMember } from "../../test/members";
import { asPublisher, publishFixture } from "../../test/publishing";
import { getApp, getArtifact, listApps, listReleases, readAppArtwork } from "../catalog/apps";
import { putPushSubscription } from "../clients/clients";
import type { ActiveMember } from "../context";
import { apps } from "../db/catalog";
import { notificationOutbox } from "../db/delivery";
import { serveDownload } from "../downloads/downloads";
import { createInstallationGrant } from "../downloads/grants";
import { listMyInstallations, recordLaunchReport } from "../installations/installations";
import { changeMember } from "../membership/members";
import { removeMember } from "../membership/removal";
import { drainNotifications } from "../notifications/drain";
import { checkForUpdate, createUpdateGrant } from "../updates/check";
import { authenticateUpdateCredential, issueUpdateCredential } from "../updates/credentials";
import { setAppGroups } from "./app-groups";
import { addGroupMember, removeGroupMember } from "./group-members";
import { createGroup } from "./groups";
import { ALL_MEMBERS, loadAppAccess } from "./rule";

const code = (promise: Promise<unknown>) =>
    promise.then(
        () => "accepted",
        (error: { code?: string }) => error.code,
    );

/** Signed by pkg's team, so the update protocol covers it, but not pkg itself. */
const boxie = { teamId: "PKGTEAM123", bundleId: "com.example.boxie", name: "Boxie" };

/** An administrator, a member inside "Beta Testers", one outside it, and Boxie restricted to it. */
async function restricted() {
    const context = await testContext({ uploadPartBytes: 4096 });
    const admin = await seedMember(context, "admin@example.com", "administrator");
    const insider = await seedMember(context, "sam@example.com");
    const outsider = await seedMember(context, "alex@example.com");
    const beta = await createGroup(context, admin, { name: "Beta Testers" });
    await addGroupMember(context, admin, beta.id, insider.email);
    const receipt = await publishFixture(context, asPublisher(admin), boxie);
    await setAppGroups(context, admin, receipt.app.id, [beta.id]);
    return { context, admin, insider, outsider, beta, receipt };
}

function tokenOf(manifestUrl: string): string {
    return new URL(manifestUrl).pathname.split("/")[2] ?? "";
}

const download = (context: TestContext, token: string) =>
    serveDownload(context, {
        token,
        file: "manifest",
        method: "GET",
        range: null,
        ifNoneMatch: null,
        ifRange: null,
    });

describe("the app-access rule", () => {
    it("matches the reference rule on every surface, for any groups, assignments and roles", async () => {
        const world = fc.record({
            viewers: fc.array(fc.constantFrom("member", "administrator"), {
                minLength: 1,
                maxLength: 4,
            }),
            groups: fc.array(fc.array(fc.nat({ max: 3 }), { maxLength: 4 }), { maxLength: 3 }),
            apps: fc.array(fc.array(fc.nat({ max: 3 }), { maxLength: 4 }), {
                minLength: 1,
                maxLength: 4,
            }),
        });
        await fc.assert(
            fc.asyncProperty(world, async ({ viewers: roles, groups: lists, apps: wanted }) => {
                const context = await testContext();
                const admin = await seedMember(context, "root@example.com", "administrator");
                const viewers: ActiveMember[] = [];
                for (const [index, role] of roles.entries()) {
                    viewers.push(await seedMember(context, `v${index}@example.com`, role));
                }
                const groupIds: string[] = [];
                const listed = new Map<string, Set<string>>();
                for (const [index, members] of lists.entries()) {
                    const group = await createGroup(context, admin, { name: `g${index}` });
                    groupIds.push(group.id);
                    listed.set(group.id, new Set());
                    for (const position of members) {
                        const viewer = viewers[position % viewers.length];
                        if (!viewer) continue;
                        await addGroupMember(context, admin, group.id, viewer.email);
                        listed.get(group.id)?.add(viewer.email);
                    }
                }
                const assigned = new Map<string, string[]>();
                for (const [index, picks] of wanted.entries()) {
                    const id = `app_${index}`;
                    const now = context.clock.now();
                    await context.persistence.db.insert(apps).values({
                        id,
                        teamId: "T",
                        bundleId: `b${index}`,
                        name: `App ${index}`,
                        createdAt: now,
                        updatedAt: now,
                    });
                    const choices = [ALL_MEMBERS.id, ...groupIds];
                    const chosen = [...new Set(picks.map(pick => choices[pick % choices.length]))];
                    const picked = chosen.filter((id): id is string => id !== undefined);
                    // All members stands alone: it already holds every custom group's addresses.
                    const groupsOfApp = picked.includes(ALL_MEMBERS.id) ? [ALL_MEMBERS.id] : picked;
                    await setAppGroups(context, admin, id, groupsOfApp);
                    assigned.set(id, groupsOfApp);
                }
                const reference = (viewer: ActiveMember, appId: string) =>
                    viewer.role === "administrator" ||
                    (assigned.get(appId) ?? []).some(
                        groupId =>
                            groupId === ALL_MEMBERS.id ||
                            (listed.get(groupId)?.has(viewer.email) ?? false),
                    );
                const access = await loadAppAccess(context);
                for (const viewer of viewers) {
                    const expected = [...assigned.keys()].filter(id => reference(viewer, id));
                    const seen: string[] = [];
                    let cursor: string | undefined;
                    do {
                        const page = await listApps(context, viewer, { limit: 1, cursor });
                        seen.push(...page.items.map(app => app.id));
                        cursor = page.nextCursor ?? undefined;
                        expect(page.items.length > 0 || seen.length === 0).toBe(true);
                    } while (cursor !== undefined);
                    expect(seen.sort()).toEqual(expected.sort());
                    for (const appId of assigned.keys()) {
                        const allowed = reference(viewer, appId);
                        expect(access.mayAccess(viewer, appId)).toBe(allowed);
                        expect(await code(getApp(context, viewer, appId))).toBe(
                            allowed ? "accepted" : "app.not-found",
                        );
                    }
                }
            }),
            { numRuns: 25 },
        );
        // Each run builds a database; under the full gate's load 25 of them can take seconds.
    }, 60_000);

    it("gives a member whose account is no longer active no access", async () => {
        const { context, admin, insider, receipt } = await restricted();
        await removeMember(context, admin, insider.email);
        expect(await code(getApp(context, insider, receipt.app.id))).toBe("app.not-found");
        const access = await loadAppAccess(context);
        expect(access.mayAccess(insider, receipt.app.id)).toBe(false);
        expect(access.mayAccess({ memberId: "mem_unknown" }, receipt.app.id)).toBe(false);
    });

    it("takes administrator-only apps and their download links from a demoted administrator", async () => {
        const context = await testContext({ uploadPartBytes: 4096 });
        const owner = await seedMember(context, "owner@example.com", "administrator");
        const helper = await seedMember(context, "helper@example.com", "administrator");
        const receipt = await publishFixture(context, asPublisher(owner));
        await setAppGroups(context, owner, receipt.app.id, []);
        const grant = await createInstallationGrant(context, helper, receipt.artifact.id);
        await changeMember(context, owner, helper.email, { role: "member" });
        const demoted = { ...helper, role: "member" as const };
        expect((await listApps(context, demoted, {})).items).toEqual([]);
        expect(await code(download(context, tokenOf(grant.manifestUrl)))).toBe("download.revoked");
    });
});

describe("catalog", () => {
    it("shows a restricted app only to its groups and administrators, as if it did not exist", async () => {
        const { context, admin, insider, outsider, receipt, beta } = await restricted();
        const appId = receipt.app.id;
        const artifactId = receipt.artifact.id;
        expect((await listApps(context, outsider, {})).items).toEqual([]);
        expect(await code(getApp(context, outsider, appId))).toBe("app.not-found");
        expect(await code(listReleases(context, outsider, appId, {}))).toBe("app.not-found");
        expect(await code(readAppArtwork(context, outsider, appId))).toBe("app.not-found");
        expect(await code(getArtifact(context, outsider, artifactId))).toBe("artifact.not-found");

        expect((await listApps(context, insider, {})).items.map(app => app.id)).toEqual([appId]);
        expect((await getApp(context, insider, appId)).groups).toBeNull();
        expect((await listReleases(context, insider, appId, {})).items).toHaveLength(1);
        expect((await getArtifact(context, insider, artifactId)).id).toBe(artifactId);
        expect(await code(readAppArtwork(context, insider, appId))).toBe("image.not-found");

        expect((await getApp(context, admin, appId)).groups).toEqual([
            { id: beta.id, name: "Beta Testers", builtIn: false },
        ]);
    });

    it("pages a member's catalog without gaps around apps they may not see", async () => {
        const { context, admin, outsider } = await restricted();
        for (const name of ["Alpha", "Zulu"]) {
            await publishFixture(context, asPublisher(admin), {
                bundleId: `com.example.${name.toLowerCase()}`,
                name,
            });
        }
        const first = await listApps(context, outsider, { limit: 1 });
        expect(first.items.map(app => app.name)).toEqual(["Alpha"]);
        const second = await listApps(context, outsider, {
            limit: 1,
            cursor: first.nextCursor ?? undefined,
        });
        expect(second.items.map(app => app.name)).toEqual(["Zulu"]);
        expect(second.nextCursor).toBeNull();
    });

    it("gives every existing and new app All members, and administrators every app", async () => {
        const context = await testContext({ uploadPartBytes: 4096 });
        const admin = await seedMember(context, "admin@example.com", "administrator");
        const member = await seedMember(context, "member@example.com");
        const receipt = await publishFixture(context, asPublisher(admin));
        expect((await getApp(context, admin, receipt.app.id)).groups).toEqual([
            { id: ALL_MEMBERS.id, name: "All members", builtIn: true },
        ]);
        expect((await listApps(context, member, {})).items).toHaveLength(1);
        await setAppGroups(context, admin, receipt.app.id, []);
        expect((await listApps(context, member, {})).items).toEqual([]);
        expect((await listApps(context, admin, {})).items).toHaveLength(1);
    });
});

describe("downloads", () => {
    it("grants a restricted build only to its groups, as if the build did not exist", async () => {
        const { context, insider, outsider, receipt } = await restricted();
        expect(await code(createInstallationGrant(context, outsider, receipt.artifact.id))).toBe(
            "artifact.not-found",
        );
        const grant = await createInstallationGrant(context, insider, receipt.artifact.id);
        expect((await download(context, tokenOf(grant.manifestUrl))).status).toBe(200);
    });

    it("revokes unexpired download links once a member leaves the app's groups", async () => {
        const { context, admin, insider, beta, receipt } = await restricted();
        const grant = await createInstallationGrant(context, insider, receipt.artifact.id);
        await removeGroupMember(context, admin, beta.id, insider.email);
        expect(await code(download(context, tokenOf(grant.manifestUrl)))).toBe("download.revoked");
        await addGroupMember(context, admin, beta.id, insider.email);
        expect((await download(context, tokenOf(grant.manifestUrl))).status).toBe(200);
        await setAppGroups(context, admin, receipt.app.id, []);
        expect(await code(download(context, tokenOf(grant.manifestUrl)))).toBe("download.revoked");
    });
});

describe("notifications", () => {
    let devices = 0;
    async function subscribe(context: TestContext, member: ActiveMember) {
        devices += 1;
        await putPushSubscription(context, member.memberId, `client-${member.memberId}`, {
            token: devices.toString(16).padStart(64, "0"),
            environment: "production",
            topic: "dev.gotpkg.pkg",
        });
    }

    it("queues a new build only for subscribers who may access the app", async () => {
        const { context, admin, insider, outsider, receipt } = await restricted();
        for (const member of [admin, insider, outsider]) await subscribe(context, member);
        const next = await publishFixture(
            context,
            asPublisher(admin),
            { ...boxie, build: "101" },
            { expectedCurrentArtifactId: receipt.artifact.id },
        );
        expect(next.notifications).toEqual({ state: "queued", recipients: 2 });
        const queued = await context.persistence.db.select().from(notificationOutbox);
        expect(queued.map(row => row.memberId).sort()).toEqual(
            [admin.memberId, insider.memberId].sort(),
        );
    });

    it("cancels a queued notification for a member who lost access before it was sent", async () => {
        const { context, admin, insider, beta, receipt } = await restricted();
        await subscribe(context, insider);
        await publishFixture(
            context,
            asPublisher(admin),
            { ...boxie, build: "101" },
            { expectedCurrentArtifactId: receipt.artifact.id },
        );
        await removeGroupMember(context, admin, beta.id, insider.email);
        expect(await drainNotifications(context)).toMatchObject({ claimed: 1, cancelled: 1 });
        expect(context.notifications.batches.flat()).toEqual([]);
    });
});

describe("in-app updates", () => {
    it("answers unknown-app and refuses grants for an app the member may not access", async () => {
        const { context, admin, outsider, receipt } = await restricted();
        const issued = await issueUpdateCredential(context, outsider.memberId, "client-1");
        const caller = await authenticateUpdateCredential(context, issued.credential);
        const running = { ...boxie, version: "1.0", build: "1", osVersion: "27.0" };
        expect(await checkForUpdate(context, caller, running)).toEqual({
            outcome: "unknown-app",
            runningBuildWithdrawn: false,
            release: null,
            reason: null,
        });
        const grant = { ...boxie, artifactId: receipt.artifact.id };
        expect(await code(createUpdateGrant(context, caller, grant))).toBe("update.offer-stale");

        const adminIssued = await issueUpdateCredential(context, admin.memberId, "client-2");
        const adminCaller = await authenticateUpdateCredential(context, adminIssued.credential);
        expect((await checkForUpdate(context, adminCaller, running)).outcome).toBe("available");
    });

    it("keeps a member's own launch reports but hides the app they may no longer access", async () => {
        const { context, admin, insider, beta } = await restricted();
        const issued = await issueUpdateCredential(context, insider.memberId, "client-1");
        const caller = await authenticateUpdateCredential(context, issued.credential);
        const report = {
            ...boxie,
            installationId: "inst-1",
            version: "1.0",
            build: "1",
            osVersion: "27.0",
        };
        await recordLaunchReport(context, caller, report);
        const before = await listMyInstallations(context, insider.memberId, {});
        expect(before.items[0]).toMatchObject({ appName: "Boxie", updateAvailable: true });
        await removeGroupMember(context, admin, beta.id, insider.email);
        await recordLaunchReport(context, caller, report);
        const after = await listMyInstallations(context, insider.memberId, {});
        expect(after.items).toEqual([
            expect.objectContaining({
                id: "inst-1",
                appId: null,
                appName: null,
                bundleId: "com.example.boxie",
                updateAvailable: false,
            }),
        ]);
    });
});
