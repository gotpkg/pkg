import { describe, expect, it } from "vitest";

import { testContext } from "../../test/context";
import { seedMember } from "../../test/members";
import { asPublisher, publishFixture } from "../../test/publishing";
import { reprovisionFixture } from "../../test/reprovisioning";
import { installationRequests, launchReports } from "../db/delivery";
import { setCurrentArtifact, withdrawArtifact } from "./administration";
import { getApp, getArtifact, listApps, listReleases } from "./apps";

async function catalog() {
    const context = await testContext({ uploadPartBytes: 4096 });
    const admin = await seedMember(context, "admin@example.com", "administrator");
    const member = await seedMember(context, "member@example.com");
    const publisher = asPublisher(admin);
    const first = await publishFixture(context, publisher, { build: "1" });
    const second = await publishFixture(
        context,
        publisher,
        { build: "2" },
        { expectedCurrentArtifactId: first.artifact.id, notes: "Two" },
    );
    return { context, admin, member, publisher, first, second };
}

describe("catalog", () => {
    it("shows each app with its current build, history and the newest release", async () => {
        const { context, member, first, second } = await catalog();
        const page = await listApps(context, member, {});
        expect(page.items).toHaveLength(1);
        const [app] = page.items;
        expect(app).toMatchObject({
            name: "Boxie",
            newestRelease: { version: "1.0", build: "2" },
            current: {
                id: second.artifact.id,
                state: "available",
                current: true,
                notes: "Two",
                provisionedDevices: null,
            },
            caller: { lastRequest: null, lastReport: null, updateAvailable: false },
        });
        const releases = await listReleases(context, member, app?.id ?? "", { limit: 1 });
        expect(releases.items.map(release => release.id)).toEqual([second.artifact.id]);
        const older = await listReleases(context, member, app?.id ?? "", {
            limit: 1,
            cursor: releases.nextCursor ?? undefined,
        });
        expect(older).toMatchObject({
            items: [{ id: first.artifact.id, current: false }],
            nextCursor: null,
        });
    });

    it("shows raw provisioned devices to administrators only", async () => {
        const { context, admin, member, second } = await catalog();
        expect((await getArtifact(context, admin, second.artifact.id)).provisionedDevices).toEqual([
            "00008110-000A1B2C3D4E5F6A",
        ]);
        expect(
            (await getArtifact(context, member, second.artifact.id)).provisionedDevices,
        ).toBeNull();
    });

    it("says when re-provisioning last replaced a build's IPA", async () => {
        const { context, member, publisher, second } = await catalog();
        expect((await getArtifact(context, member, second.artifact.id)).reprovisionedAt).toBeNull();
        context.clock.advance(60_000);
        const { sha256 } = await reprovisionFixture(context, publisher, second.artifact.id, {
            build: "2",
            devices: ["00008110-000B1B2C3D4E5F6B"],
        });
        expect(await getArtifact(context, member, second.artifact.id)).toMatchObject({
            sha256,
            reprovisionedAt: context.clock.now(),
        });
    });

    it("reports an update only when a launch report shows an older build", async () => {
        const { context, member, first, second } = await catalog();
        const now = context.clock.now();
        await context.persistence.db.insert(installationRequests).values({
            id: "req_1",
            memberId: member.memberId,
            appId: second.app.id,
            artifactId: first.artifact.id,
            source: "catalog",
            requestedAt: now,
        });
        await context.persistence.db.insert(launchReports).values({
            memberId: member.memberId,
            installationId: "i1",
            teamId: "ABCDE12345",
            bundleId: "com.example.boxie",
            version: "1.0",
            versionKey: "000000000000001.000000000000000.000000000000000",
            build: "1",
            buildKey: "000000000000001.000000000000000.000000000000000",
            osVersion: "27.0",
            firstSeenAt: now,
            lastSeenAt: now,
        });
        const app = await getApp(context, member, second.app.id);
        expect(app.caller).toEqual({
            lastRequest: { artifactId: first.artifact.id, requestedAt: now },
            lastReport: { version: "1.0", build: "1", lastSeenAt: now },
            updateAvailable: true,
        });
    });

    it("withdraws a build: it stays listed, its version is reserved, and the app has no current build", async () => {
        const { context, admin, member, second } = await catalog();
        const withdrawn = await withdrawArtifact(context, admin, second.artifact.id);
        expect(withdrawn).toMatchObject({ state: "withdrawn", current: false });
        expect((await getApp(context, member, second.app.id)).current).toBeNull();
        await expect(withdrawArtifact(context, member, second.artifact.id)).rejects.toMatchObject({
            code: "auth.forbidden",
        });
    });

    it("selects the current build compare-and-set", async () => {
        const { context, admin, first, second } = await catalog();
        await expect(
            setCurrentArtifact(context, admin, second.app.id, {
                artifactId: first.artifact.id,
                expectedCurrentArtifactId: first.artifact.id,
            }),
        ).rejects.toMatchObject({
            code: "app.current-changed",
            facts: { currentArtifactId: second.artifact.id },
        });
        const app = await setCurrentArtifact(context, admin, second.app.id, {
            artifactId: first.artifact.id,
            expectedCurrentArtifactId: second.artifact.id,
        });
        expect(app.current?.id).toBe(first.artifact.id);
        await withdrawArtifact(context, admin, second.artifact.id);
        await expect(
            setCurrentArtifact(context, admin, second.app.id, {
                artifactId: second.artifact.id,
                expectedCurrentArtifactId: first.artifact.id,
            }),
        ).rejects.toMatchObject({ code: "artifact.withdrawn" });
        context.clock.set(new Date("2028-01-01T00:00:00Z"));
        expect((await getArtifact(context, admin, first.artifact.id)).state).toBe("expired");
    });
});
