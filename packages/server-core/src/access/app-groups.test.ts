import { describe, expect, it } from "vitest";

import { testContext } from "../../test/context";
import { seedMember } from "../../test/members";
import { asPublisher, publishFixture } from "../../test/publishing";
import { getApp } from "../catalog/apps";
import { apps } from "../db/catalog";
import { auditReceipts } from "../db/membership";
import { setAppGroups } from "./app-groups";
import { createGroup } from "./groups";
import { ALL_MEMBERS } from "./rule";

async function server() {
    const context = await testContext({ uploadPartBytes: 4096 });
    const admin = await seedMember(context, "admin@example.com", "administrator");
    const member = await seedMember(context, "sam@example.com");
    const beta = await createGroup(context, admin, { name: "Beta Testers" });
    return { context, admin, member, beta };
}

const code = (promise: Promise<unknown>) =>
    promise.then(
        () => "accepted",
        (error: { code?: string }) => error.code,
    );

const pkg = { teamId: "PKGTEAM123", bundleId: "dev.gotpkg.pkg", name: "pkg" };
const allMembers = { id: ALL_MEMBERS.id, name: "All members", builtIn: true };

describe("an app's groups", () => {
    it("are replaced by an administrator, and an empty list leaves the app to administrators", async () => {
        const { context, admin, member, beta } = await server();
        const receipt = await publishFixture(context, asPublisher(admin));
        const app = await setAppGroups(context, admin, receipt.app.id, [beta.id, beta.id]);
        expect(app.groups).toEqual([{ id: beta.id, name: "Beta Testers", builtIn: false }]);
        expect((await setAppGroups(context, admin, receipt.app.id, [])).groups).toEqual([]);
        expect(await code(getApp(context, member, receipt.app.id))).toBe("app.not-found");
        const audited = await context.persistence.db.select().from(auditReceipts);
        // One for the first publication, then one for each change.
        expect(audited.filter(row => row.action === "app.groups-changed")).toHaveLength(3);
    });

    it("refuses unknown groups, missing apps and members who are not administrators", async () => {
        const { context, admin, member, beta } = await server();
        const receipt = await publishFixture(context, asPublisher(admin));
        expect(await code(setAppGroups(context, admin, receipt.app.id, ["grp_missing"]))).toBe(
            "group.unknown",
        );
        expect(await code(setAppGroups(context, admin, "app_missing", [beta.id]))).toBe(
            "app.not-found",
        );
        expect(await code(setAppGroups(context, member, receipt.app.id, [beta.id]))).toBe(
            "auth.forbidden",
        );
        expect((await getApp(context, admin, receipt.app.id)).groups).toEqual([allMembers]);
    });

    it("always keep All members on the server's pkg app", async () => {
        const { context, admin, beta } = await server();
        const receipt = await publishFixture(context, asPublisher(admin), pkg);
        expect(await code(setAppGroups(context, admin, receipt.app.id, [beta.id]))).toBe(
            "app.all-members-required",
        );
        expect(await code(setAppGroups(context, admin, receipt.app.id, []))).toBe(
            "app.all-members-required",
        );
        const kept = await setAppGroups(context, admin, receipt.app.id, [ALL_MEMBERS.id]);
        expect(kept.groups).toEqual([allMembers]);
    });

    it("never combine All members with a custom group", async () => {
        const { context, admin, beta } = await server();
        const receipt = await publishFixture(context, asPublisher(admin));
        await setAppGroups(context, admin, receipt.app.id, [beta.id]);
        expect(
            await code(setAppGroups(context, admin, receipt.app.id, [beta.id, ALL_MEMBERS.id])),
        ).toBe("app.all-members-combined");
        // A refused change leaves the app's groups as they were.
        expect(
            (await getApp(context, admin, receipt.app.id)).groups?.map(group => group.id),
        ).toEqual([beta.id]);
        expect(
            await code(
                publishFixture(
                    context,
                    asPublisher(admin),
                    { bundleId: "com.example.fresh" },
                    { groupIds: [ALL_MEMBERS.id, beta.id] },
                ),
            ),
        ).toBe("app.all-members-combined");
        expect(await context.persistence.db.select().from(apps)).toHaveLength(1);
    });
});

describe("publishing a new app", () => {
    it("gives it the groups its first publication names, and never changes them again", async () => {
        const { context, admin, beta } = await server();
        const first = await publishFixture(
            context,
            asPublisher(admin),
            { build: "1" },
            { groupIds: [beta.id] },
        );
        expect((await getApp(context, admin, first.app.id)).groups).toEqual([
            { id: beta.id, name: "Beta Testers", builtIn: false },
        ]);
        const audited = await context.persistence.db.select().from(auditReceipts);
        expect(audited.find(row => row.action === "app.groups-changed")).toMatchObject({
            subject: first.app.id,
            details: { groupIds: [beta.id], previous: [] },
        });
        const again = await publishFixture(
            context,
            asPublisher(admin),
            { build: "2" },
            { expectedCurrentArtifactId: first.artifact.id },
        );
        expect(again.outcome).toBe("published");
        expect((await getApp(context, admin, first.app.id)).groups?.map(group => group.id)).toEqual(
            [beta.id],
        );
    });

    it("refuses groups for an app the server already has, publishing nothing", async () => {
        const { context, admin, beta } = await server();
        const first = await publishFixture(context, asPublisher(admin), { build: "1" });
        expect(
            await code(
                publishFixture(
                    context,
                    asPublisher(admin),
                    { build: "2" },
                    { expectedCurrentArtifactId: first.artifact.id, groupIds: [beta.id] },
                ),
            ),
        ).toBe("publication.existing-app-groups");
        expect((await getApp(context, admin, first.app.id)).current?.id).toBe(first.artifact.id);
    });

    it("lets only administrators choose groups, only existing ones, and keeps All members on pkg", async () => {
        const { context, admin, beta } = await server();
        const automation = {
            kind: "automation" as const,
            credential: { id: "auc_1", appIds: null, createdBy: admin.memberId },
        };
        expect(await code(publishFixture(context, automation, {}, { groupIds: [beta.id] }))).toBe(
            "auth.forbidden",
        );
        expect(
            await code(
                publishFixture(context, asPublisher(admin), {}, { groupIds: ["grp_missing"] }),
            ),
        ).toBe("group.unknown");
        expect(
            await code(publishFixture(context, asPublisher(admin), pkg, { groupIds: [beta.id] })),
        ).toBe("app.all-members-required");
        expect(await context.persistence.db.select().from(apps)).toEqual([]);
        const published = await publishFixture(context, automation);
        expect((await getApp(context, admin, published.app.id)).groups).toEqual([allMembers]);
    });
});
