import { describe, expect, it } from "vitest";

import { testContext } from "../../test/context";
import { seedMember } from "../../test/members";
import { asPublisher, publishFixture } from "../../test/publishing";
import { withdrawArtifact } from "../catalog/administration";
import { getApp } from "../catalog/apps";
import {
    deleteMyInstallation,
    listAppInstallations,
    listMyInstallations,
    pruneLaunchReports,
    recordLaunchReport,
} from "../installations/installations";
import { removeMember } from "../membership/removal";
import { checkForUpdate, createUpdateGrant } from "./check";
import {
    authenticateUpdateCredential,
    issueUpdateCredential,
    revokeFoundUpdateCredential,
    revokeUpdateCredentials,
} from "./credentials";

const hour = 60 * 60 * 1000;
const day = 24 * hour;
const running = {
    teamId: "PKGTEAM123",
    bundleId: "dev.gotpkg.store",
    version: "1.0",
    build: "1",
    osVersion: "27.0",
};

async function connected() {
    const context = await testContext({ uploadPartBytes: 4096 });
    const admin = await seedMember(context, "admin@example.com", "administrator");
    const member = await seedMember(context, "member@example.com");
    const issued = await issueUpdateCredential(context, member.memberId, "client-1");
    const caller = await authenticateUpdateCredential(context, issued.credential);
    return { context, admin, member, issued, caller };
}

const code = (promise: Promise<unknown>) =>
    promise.then(
        () => "accepted",
        (error: { code?: string }) => error.code,
    );

describe("update credentials", () => {
    it("issues a pkgu_ credential for the pkg team that lasts 30 days", async () => {
        const { context, issued, caller, member } = await connected();
        expect(issued).toMatchObject({ origin: "https://store.example.com", protocolVersion: 1 });
        expect(issued.credential).toMatch(/^pkgu_[A-Za-z0-9_-]{43}$/);
        expect(issued.expiresAt).toEqual(new Date(context.clock.now().getTime() + 30 * day));
        expect(caller).toMatchObject({
            memberId: member.memberId,
            clientInstallationId: "client-1",
            teamId: "PKGTEAM123",
        });
        context.clock.advance(30 * day);
        expect(await code(authenticateUpdateCredential(context, issued.credential))).toBe(
            "update.credential-expired",
        );
    });

    it("keeps a rotated credential working for at most 24 hours", async () => {
        const { context, issued, member } = await connected();
        const rotated = await issueUpdateCredential(context, member.memberId, "client-1");
        context.clock.advance(23 * hour);
        expect(await code(authenticateUpdateCredential(context, issued.credential))).toBe(
            "accepted",
        );
        await issueUpdateCredential(context, member.memberId, "client-1");
        context.clock.advance(hour);
        expect(await code(authenticateUpdateCredential(context, issued.credential))).toBe(
            "update.credential-revoked",
        );
        expect(await code(authenticateUpdateCredential(context, rotated.credential))).toBe(
            "accepted",
        );
    });

    it("tells missing, revoked and disabled-member credentials apart from expired ones", async () => {
        const { context, issued, admin, member } = await connected();
        expect(await code(authenticateUpdateCredential(context, null))).toBe(
            "update.credential-missing",
        );
        expect(await code(authenticateUpdateCredential(context, "pkgu_unknown"))).toBe(
            "update.credential-revoked",
        );
        await revokeUpdateCredentials(context, member.memberId, "client-1");
        expect(await code(authenticateUpdateCredential(context, issued.credential))).toBe(
            "update.credential-revoked",
        );
        const found = await issueUpdateCredential(context, member.memberId, "client-2");
        await revokeFoundUpdateCredential(context, found.credential);
        expect(await code(authenticateUpdateCredential(context, found.credential))).toBe(
            "update.credential-revoked",
        );
        const last = await issueUpdateCredential(context, member.memberId, "client-3");
        await removeMember(context, admin, member.email);
        expect(await code(authenticateUpdateCredential(context, last.credential))).toBe(
            "update.credential-revoked",
        );
    });
});

describe("checkForUpdate", () => {
    it("answers unknown-app, up-to-date and available, without URLs", async () => {
        const { context, admin, caller } = await connected();
        expect(await checkForUpdate(context, caller, running)).toEqual({
            outcome: "unknown-app",
            runningBuildWithdrawn: false,
            release: null,
            reason: null,
        });
        const first = await publishFixture(context, asPublisher(admin), {
            teamId: "PKGTEAM123",
            bundleId: "dev.gotpkg.store",
            version: "1.0",
            build: "1",
        });
        expect((await checkForUpdate(context, caller, running)).outcome).toBe("up-to-date");
        const second = await publishFixture(
            context,
            asPublisher(admin),
            {
                teamId: "PKGTEAM123",
                bundleId: "dev.gotpkg.store",
                version: "1.0",
                build: "2",
                minimumOS: "27.1",
            },
            { expectedCurrentArtifactId: first.artifact.id, notes: "Faster" },
        );
        const check = await checkForUpdate(context, caller, running);
        expect(check).toMatchObject({
            outcome: "unavailable",
            reason: "requires-newer-os",
            release: { artifactId: second.artifact.id, notes: "Faster" },
        });
        expect(JSON.stringify(check)).not.toMatch(/https?:|itms/);
        expect(
            await checkForUpdate(context, caller, { ...running, osVersion: "27.1" }),
        ).toMatchObject({ outcome: "available", reason: null });
        await withdrawArtifact(context, admin, first.artifact.id);
        expect(
            (await checkForUpdate(context, caller, { ...running, osVersion: "27.1" }))
                .runningBuildWithdrawn,
        ).toBe(true);
        context.clock.set(new Date("2028-01-01T00:00:00Z"));
        expect(
            await checkForUpdate(context, caller, { ...running, osVersion: "28.0" }),
        ).toMatchObject({ outcome: "unavailable", reason: "expired" });
    });

    it("stays within 256 KiB at the largest notes publication accepts", async () => {
        const { context, admin, caller } = await connected();
        await publishFixture(
            context,
            asPublisher(admin),
            { teamId: "PKGTEAM123", bundleId: "dev.gotpkg.store", build: "9" },
            { notes: "😀".repeat(5000) },
        );
        const check = await checkForUpdate(context, caller, running);
        expect(new TextEncoder().encode(JSON.stringify(check)).length).toBeLessThanOrEqual(
            context.config.limits.updateCheckMaxBytes,
        );
    });

    it("refuses apps of other teams and malformed versions", async () => {
        const { context, caller } = await connected();
        expect(
            await code(checkForUpdate(context, caller, { ...running, teamId: "OTHER12345" })),
        ).toBe("update.team-mismatch");
        expect(
            await code(checkForUpdate(context, caller, { ...running, version: "1.0-beta" })),
        ).toBe("update.invalid-request");
    });
});

describe("createUpdateGrant", () => {
    it("grants only the current available build of an app signed by the credential's team", async () => {
        const { context, admin, caller } = await connected();
        const pkg = { teamId: "PKGTEAM123", bundleId: "dev.gotpkg.store" };
        const first = await publishFixture(context, asPublisher(admin), { ...pkg, build: "1" });
        const second = await publishFixture(
            context,
            asPublisher(admin),
            { ...pkg, build: "2" },
            { expectedCurrentArtifactId: first.artifact.id },
        );
        const grant = await createUpdateGrant(context, caller, {
            ...pkg,
            artifactId: second.artifact.id,
        });
        expect(grant.itmsServicesUrl).toMatch(
            /^itms-services:\/\/\?action=download-manifest&url=https%3A%2F%2Fstore\.example\.com%2Fdl%2F/,
        );
        expect(
            await code(
                createUpdateGrant(context, caller, { ...pkg, artifactId: first.artifact.id }),
            ),
        ).toBe("update.offer-stale");
        const other = await publishFixture(context, asPublisher(admin), {
            teamId: "ABCDE12345",
            bundleId: "com.example.boxie",
        });
        expect(
            await code(
                createUpdateGrant(context, caller, {
                    teamId: "ABCDE12345",
                    bundleId: "com.example.boxie",
                    artifactId: other.artifact.id,
                }),
            ),
        ).toBe("update.team-mismatch");
        await withdrawArtifact(context, admin, second.artifact.id);
        expect(
            await code(
                createUpdateGrant(context, caller, { ...pkg, artifactId: second.artifact.id }),
            ),
        ).toBe("update.offer-stale");
    });
});

describe("launch reports", () => {
    it("keeps the latest report per installation and shows updates", async () => {
        const { context, admin, member, caller } = await connected();
        const pkg = { teamId: "PKGTEAM123", bundleId: "dev.gotpkg.store" };
        const first = await publishFixture(context, asPublisher(admin), { ...pkg, build: "1" });
        const report = { installationId: "inst-1", ...running };
        await recordLaunchReport(context, caller, report);
        const firstSeen = context.clock.now();
        context.clock.advance(hour);
        await publishFixture(
            context,
            asPublisher(admin),
            { ...pkg, build: "2" },
            { expectedCurrentArtifactId: first.artifact.id },
        );
        await recordLaunchReport(context, caller, { ...report, osVersion: "27.1" });
        const page = await listMyInstallations(context, member.memberId, {});
        expect(page.items).toEqual([
            expect.objectContaining({
                id: "inst-1",
                appId: first.app.id,
                appName: "Boxie",
                osVersion: "27.1",
                firstSeenAt: firstSeen,
                lastSeenAt: context.clock.now(),
                updateAvailable: true,
            }),
        ]);
        expect((await getApp(context, member, first.app.id)).caller.updateAvailable).toBe(true);
        const forAdmin = await listAppInstallations(context, admin, first.app.id, {});
        expect(forAdmin.items).toEqual([
            expect.objectContaining({
                member: { memberId: member.memberId, name: "member", email: "member@example.com" },
                installationId: "inst-1",
            }),
        ]);
        await recordLaunchReport(context, caller, {
            ...report,
            installationId: "unknown-app",
            bundleId: "com.example.unlisted",
        });
        expect((await listMyInstallations(context, member.memberId, {})).items).toHaveLength(2);
        expect(await deleteMyInstallation(context, member.memberId, "inst-1")).toBe(true);
        expect(await deleteMyInstallation(context, member.memberId, "inst-1")).toBe(false);
    });

    it("deletes records unseen for 180 days, and refuses other teams' apps", async () => {
        const { context, member, caller } = await connected();
        await recordLaunchReport(context, caller, { installationId: "old", ...running });
        context.clock.advance(180 * day);
        await recordLaunchReport(context, caller, { installationId: "fresh", ...running });
        expect(await pruneLaunchReports(context)).toBe(1);
        expect(
            (await listMyInstallations(context, member.memberId, {})).items.map(item => item.id),
        ).toEqual(["fresh"]);
        expect(
            await code(
                recordLaunchReport(context, caller, {
                    installationId: "x",
                    ...running,
                    teamId: "OTHER12345",
                }),
            ),
        ).toBe("update.team-mismatch");
    });
});
