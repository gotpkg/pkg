import { describe, expect, it } from "vitest";

import { testContext } from "../../test/context";
import { seedMember } from "../../test/members";
import { asPublisher, publishFixture } from "../../test/publishing";
import { getApp } from "../catalog/apps";
import { auditReceipts } from "../db/membership";
import { changeMember, listMembers, putMember } from "../membership/members";
import { removeMember } from "../membership/removal";
import { setAppGroups } from "./app-groups";
import { addGroupMember, listGroupMembers, removeGroupMember } from "./group-members";
import { createGroup, deleteGroup, getGroup, listGroups, updateGroup } from "./groups";
import { ALL_MEMBERS } from "./rule";

async function server() {
    const context = await testContext({ uploadPartBytes: 4096 });
    const admin = await seedMember(context, "admin@example.com", "administrator");
    const member = await seedMember(context, "sam@example.com");
    return { context, admin, member };
}

const code = (promise: Promise<unknown>) =>
    promise.then(
        () => "accepted",
        (error: { code?: string }) => error.code,
    );

describe("groups", () => {
    it("lists All members first, then custom groups by name, with their counts", async () => {
        const { context, admin } = await server();
        await putMember(context, admin, { email: "jo@example.com", delivery: "link" });
        const zeta = await createGroup(context, admin, { name: "zeta" });
        const beta = await createGroup(context, admin, {
            name: "  Beta Testers ",
            description: " Early builds ",
        });
        expect(beta).toMatchObject({
            name: "Beta Testers",
            description: "Early builds",
            builtIn: false,
            memberCount: 0,
            appCount: 0,
        });
        await addGroupMember(context, admin, beta.id, "sam@example.com");
        await publishFixture(context, asPublisher(admin));

        const page = await listGroups(context, admin, {});
        expect(page.items.map(group => group.name)).toEqual([
            "All members",
            "Beta Testers",
            "zeta",
        ]);
        expect(page.items[0]).toEqual({
            id: ALL_MEMBERS.id,
            name: "All members",
            description: null,
            builtIn: true,
            memberCount: 3,
            appCount: 1,
        });
        expect(page.items[1]).toMatchObject({ id: beta.id, memberCount: 1, appCount: 0 });
        expect(page.items[2]?.id).toBe(zeta.id);
    });

    it("pages through every group exactly once", async () => {
        const { context, admin } = await server();
        for (const name of ["c", "a", "b"]) await createGroup(context, admin, { name });
        const seen: string[] = [];
        let cursor: string | undefined;
        do {
            const page = await listGroups(context, admin, { limit: 1, cursor });
            seen.push(...page.items.map(group => group.name));
            cursor = page.nextCursor ?? undefined;
        } while (cursor !== undefined);
        expect(seen).toEqual(["All members", "a", "b", "c"]);
    });

    it("refuses a name another group has, without regard to case, All members included", async () => {
        const { context, admin } = await server();
        await createGroup(context, admin, { name: "Family" });
        expect(await code(createGroup(context, admin, { name: " family " }))).toBe(
            "group.name-taken",
        );
        expect(await code(createGroup(context, admin, { name: "ALL MEMBERS" }))).toBe(
            "group.name-taken",
        );
        expect(await code(createGroup(context, admin, { name: "All-Members" }))).toBe(
            "group.name-taken",
        );
        expect(await code(createGroup(context, admin, { name: "   " }))).toBe("request.invalid");
        expect(await code(createGroup(context, admin, { name: "x".repeat(101) }))).toBe(
            "request.invalid",
        );
    });

    it("renames a custom group and changes its description, and refuses All members", async () => {
        const { context, admin } = await server();
        const group = await createGroup(context, admin, { name: "Friends", description: "Old" });
        await createGroup(context, admin, { name: "Family" });
        expect(
            await updateGroup(context, admin, group.id, {
                name: "Close Friends",
                description: null,
            }),
        ).toMatchObject({ name: "Close Friends", description: null });
        expect(await code(updateGroup(context, admin, group.id, { name: "FAMILY" }))).toBe(
            "group.name-taken",
        );
        expect(await code(updateGroup(context, admin, ALL_MEMBERS.id, { name: "Everyone" }))).toBe(
            "group.built-in",
        );
        expect(await code(updateGroup(context, admin, "grp_missing", { name: "X" }))).toBe(
            "group.not-found",
        );
    });

    it("is managed by administrators only", async () => {
        const { context, admin, member } = await server();
        const group = await createGroup(context, admin, { name: "Family" });
        for (const attempt of [
            listGroups(context, member, {}),
            getGroup(context, member, group.id),
            createGroup(context, member, { name: "Mine" }),
            updateGroup(context, member, group.id, { name: "Mine" }),
            deleteGroup(context, member, group.id),
            listGroupMembers(context, member, group.id, {}),
            addGroupMember(context, member, group.id, member.email),
            removeGroupMember(context, member, group.id, member.email),
        ]) {
            expect(await code(attempt)).toBe("auth.forbidden");
        }
    });

    it("records every group change in the audit receipts", async () => {
        const { context, admin } = await server();
        const group = await createGroup(context, admin, { name: "Family" });
        await updateGroup(context, admin, group.id, { name: "Kin" });
        await addGroupMember(context, admin, group.id, "sam@example.com");
        await removeGroupMember(context, admin, group.id, "sam@example.com");
        await deleteGroup(context, admin, group.id);
        const actions = (await context.persistence.db.select().from(auditReceipts)).map(
            receipt => receipt.action,
        );
        expect(actions).toEqual([
            "group.created",
            "group.updated",
            "group.member-added",
            "group.member-removed",
            "group.deleted",
        ]);
    });
});

describe("group members", () => {
    it("adds invited and active addresses, idempotently, and lists them", async () => {
        const { context, admin } = await server();
        await putMember(context, admin, { email: "jo@example.com", delivery: "link" });
        const group = await createGroup(context, admin, { name: "Family" });
        await addGroupMember(context, admin, group.id, " JO@example.com ");
        const entry = await addGroupMember(context, admin, group.id, "sam@example.com");
        expect(entry.groups).toEqual([{ id: group.id, name: "Family", builtIn: false }]);
        await addGroupMember(context, admin, group.id, "sam@example.com");
        const page = await listGroupMembers(context, admin, group.id, {});
        expect(page.items.map(item => item.email)).toEqual(["jo@example.com", "sam@example.com"]);
    });

    it("refuses unlisted and disabled addresses and the built-in group", async () => {
        const { context, admin, member } = await server();
        const group = await createGroup(context, admin, { name: "Family" });
        expect(await code(addGroupMember(context, admin, group.id, "nobody@example.com"))).toBe(
            "member.not-found",
        );
        await removeMember(context, admin, member.email);
        expect(await code(addGroupMember(context, admin, group.id, member.email))).toBe(
            "member.disabled",
        );
        expect(
            await code(addGroupMember(context, admin, ALL_MEMBERS.id, "admin@example.com")),
        ).toBe("group.built-in");
        expect(
            await code(removeGroupMember(context, admin, ALL_MEMBERS.id, "admin@example.com")),
        ).toBe("group.built-in");
        expect(await code(addGroupMember(context, admin, "grp_missing", "admin@example.com"))).toBe(
            "group.not-found",
        );
    });

    it("lists every invited or active address under All members", async () => {
        const { context, admin, member } = await server();
        await putMember(context, admin, { email: "jo@example.com", delivery: "link" });
        await seedMember(context, "gone@example.com");
        await removeMember(context, admin, "gone@example.com");
        const page = await listGroupMembers(context, admin, ALL_MEMBERS.id, {});
        expect(page.items.map(item => item.email)).toEqual([
            "admin@example.com",
            "jo@example.com",
            member.email,
        ]);
    });

    it("takes an address out of every group when it leaves the allow list", async () => {
        const { context, admin, member } = await server();
        await putMember(context, admin, { email: "jo@example.com", delivery: "link" });
        const family = await createGroup(context, admin, { name: "Family" });
        await addGroupMember(context, admin, family.id, "jo@example.com");
        await addGroupMember(context, admin, family.id, member.email);
        await removeMember(context, admin, "jo@example.com");
        await removeMember(context, admin, member.email);
        expect((await listGroupMembers(context, admin, family.id, {})).items).toEqual([]);
        const again = await putMember(context, admin, { email: member.email, delivery: "link" });
        expect(again.entry.groups).toEqual([]);
    });

    it("places an address in groups when inviting it, and replaces them later", async () => {
        const { context, admin } = await server();
        const family = await createGroup(context, admin, { name: "Family" });
        const friends = await createGroup(context, admin, { name: "Friends" });
        const receipt = await putMember(context, admin, {
            email: "jo@example.com",
            delivery: "link",
            groupIds: [family.id],
        });
        expect(receipt.entry.groups.map(group => group.name)).toEqual(["Family"]);
        const added = await putMember(context, admin, {
            email: "jo@example.com",
            delivery: "link",
            groupIds: [friends.id],
        });
        expect(added.entry.groups.map(group => group.name)).toEqual(["Family", "Friends"]);
        const replaced = await changeMember(context, admin, "jo@example.com", {
            groupIds: [friends.id],
        });
        expect(replaced.groups.map(group => group.name)).toEqual(["Friends"]);
        const listed = await listMembers(context, admin, {});
        expect(listed.items.find(item => item.email === "jo@example.com")?.groups).toEqual([
            { id: friends.id, name: "Friends", builtIn: false },
        ]);
    });

    it("blames a deleted group only when one is gone", async () => {
        const { context, admin } = await server();
        const results = await Promise.allSettled([
            putMember(context, admin, { email: "jo@example.com", delivery: "link" }),
            putMember(context, admin, { email: "jo@example.com", delivery: "link" }),
        ]);
        const outcomes = results.map(result =>
            result.status === "fulfilled"
                ? "accepted"
                : ((result.reason as { code?: string }).code ?? "error"),
        );
        expect(outcomes.filter(outcome => outcome !== "accepted")).toHaveLength(1);
        expect(outcomes).not.toContain("group.unknown");
    });

    it("refuses unknown groups and All members when inviting or changing an address", async () => {
        const { context, admin, member } = await server();
        expect(
            await code(
                putMember(context, admin, {
                    email: "jo@example.com",
                    delivery: "link",
                    groupIds: ["grp_missing"],
                }),
            ),
        ).toBe("group.unknown");
        expect(
            (await listMembers(context, admin, {})).items.some(
                item => item.email === "jo@example.com",
            ),
        ).toBe(false);
        expect(
            await code(changeMember(context, admin, member.email, { groupIds: [ALL_MEMBERS.id] })),
        ).toBe("group.built-in");
        const family = await createGroup(context, admin, { name: "Family" });
        await removeMember(context, admin, member.email);
        expect(
            await code(changeMember(context, admin, member.email, { groupIds: [family.id] })),
        ).toBe("member.disabled");
    });
});

describe("deleting a group", () => {
    it("removes its members and apps, and leaves apps it was the only group of to administrators", async () => {
        const { context, admin, member } = await server();
        const family = await createGroup(context, admin, { name: "Family" });
        const friends = await createGroup(context, admin, { name: "Friends" });
        await addGroupMember(context, admin, family.id, member.email);
        const solo = await publishFixture(context, asPublisher(admin), {
            bundleId: "com.example.solo",
            name: "Solo",
        });
        const shared = await publishFixture(context, asPublisher(admin), {
            bundleId: "com.example.shared",
            name: "Shared",
        });
        await setAppGroups(context, admin, solo.app.id, [family.id]);
        await setAppGroups(context, admin, shared.app.id, [family.id, friends.id]);

        const details = await getGroup(context, admin, family.id);
        expect(details.apps).toEqual([
            { id: shared.app.id, name: "Shared", soleGroup: false },
            { id: solo.app.id, name: "Solo", soleGroup: true },
        ]);
        const receipt = await deleteGroup(context, admin, family.id);
        expect(receipt).toEqual({
            group: { id: family.id, name: "Family", builtIn: false },
            apps: details.apps,
        });
        expect((await getApp(context, admin, solo.app.id)).groups).toEqual([]);
        expect((await getApp(context, admin, shared.app.id)).groups).toEqual([
            { id: friends.id, name: "Friends", builtIn: false },
        ]);
        expect(await code(getApp(context, member, solo.app.id))).toBe("app.not-found");
        expect(await code(getGroup(context, admin, family.id))).toBe("group.not-found");
        expect(await code(deleteGroup(context, admin, ALL_MEMBERS.id))).toBe("group.built-in");
    });
});
