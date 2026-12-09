import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";

import { type TestContext, testContext } from "../../test/context";
import { seedMember, tokenFromEmail, tokenFromUrl } from "../../test/members";
import type { ActiveMember } from "../context";
import { session } from "../db/auth-schema";
import { artifacts, apps } from "../db/catalog";
import { grants, launchReports, pushSubscriptions, updateCredentials } from "../db/delivery";
import { acceptInvitation, inspectInvitation } from "./invitations";
import { changeMember, getActiveMember, listMembers, putMember } from "./members";
import { removeMember } from "./removal";

async function server() {
    const context = await testContext();
    const admin = await seedMember(context, "admin@example.com", "administrator");
    return { context, admin };
}

async function holdingEverything(context: TestContext, member: ActiveMember) {
    const { db } = context.persistence;
    const now = context.clock.now();
    const later = new Date(now.getTime() + 60_000);
    await context.persistence.atomic([
        db.insert(session).values({
            id: "s1",
            token: "t1",
            userId: member.memberId,
            expiresAt: later,
            createdAt: now,
            updatedAt: now,
        }),
        db.insert(apps).values({
            id: "app_1",
            teamId: "T",
            bundleId: "b",
            name: "A",
            createdAt: now,
            updatedAt: now,
        }),
        db.insert(artifacts).values({
            id: "art_1",
            appId: "app_1",
            sha256: "0".repeat(64),
            size: 1,
            version: "1",
            versionKey: "1",
            build: "1",
            buildKey: "1",
            name: "A",
            minimumOS: "17.0",
            supportedDevices: ["iphone"],
            signingMode: "development",
            profileExpiresAt: later,
            compatibility: {
                icloudContainers: [],
                icloudEnvironment: null,
                apsEnvironment: null,
                appGroups: [],
                keychainAccessGroups: [],
                associatedDomains: [],
            },
            compatibilityChanges: [],
            provisionedDevices: [],
            notes: "",
            storageKey: "k",
            publishedAt: now,
            publishedBy: "x",
        }),
        db.insert(grants).values({
            tokenHash: "g1",
            artifactId: "art_1",
            memberId: member.memberId,
            createdAt: now,
            expiresAt: later,
        }),
        db.insert(updateCredentials).values({
            id: "u1",
            tokenHash: "h1",
            memberId: member.memberId,
            clientInstallationId: "c1",
            teamId: "T",
            createdAt: now,
            expiresAt: later,
        }),
        db.insert(pushSubscriptions).values({
            id: "p1",
            memberId: member.memberId,
            clientInstallationId: "c1",
            token: "ab",
            environment: "production",
            topic: "dev.gotpkg.pkg",
            createdAt: now,
            updatedAt: now,
        }),
        db.insert(launchReports).values({
            memberId: member.memberId,
            installationId: "i1",
            teamId: "T",
            bundleId: "b",
            version: "1",
            versionKey: "1",
            build: "1",
            buildKey: "1",
            osVersion: "27.0",
            firstSeenAt: now,
            lastSeenAt: now,
        }),
    ]);
}

describe("putMember", () => {
    it("adds an address once, matching it case-insensitively after trimming", async () => {
        const { context, admin } = await server();
        const added = await putMember(context, admin, {
            email: " New@Example.COM ",
            delivery: "email",
        });
        expect(added).toMatchObject({
            outcome: "added",
            emailSent: true,
            emailFailure: null,
            invitationUrl: null,
        });
        expect(added.entry).toMatchObject({
            email: "new@example.com",
            state: "invited",
            role: "member",
            memberId: null,
        });
        const again = await putMember(context, admin, {
            email: "new@example.com",
            role: "administrator",
            delivery: "email",
        });
        expect(again).toMatchObject({ outcome: "invited-again" });
        expect(again.entry.role).toBe("administrator");
        const page = await listMembers(context, admin, {});
        expect(page.items.map(entry => entry.email)).toEqual([
            "admin@example.com",
            "new@example.com",
        ]);
        expect(context.email.sent.map(message => message.to)).toEqual([
            "new@example.com",
            "new@example.com",
        ]);
        expect(context.email.sent[0]?.subject).toBe("You're invited to pkg at server.example.com");
        expect(context.email.sent[0]?.text).toContain("https://server.example.com");
    });

    it("returns the link only when asked to, and emails nothing then", async () => {
        const { context, admin } = await server();
        const receipt = await putMember(context, admin, {
            email: "new@example.com",
            delivery: "link",
        });
        expect(receipt.invitationUrl).toMatch(/^https:\/\/server\.example\.com\/join#token=/);
        expect(receipt.emailSent).toBe(false);
        expect(context.email.sent).toEqual([]);
    });

    it("reports an email the provider refused without the link", async () => {
        const { context, admin } = await server();
        context.email.failing = true;
        const receipt = await putMember(context, admin, {
            email: "new@example.com",
            delivery: "email",
        });
        expect(receipt).toMatchObject({ emailSent: false, invitationUrl: null });
        expect(receipt.emailFailure).toBeTruthy();
        expect(receipt.emailFailure).not.toContain("#token=");
    });

    it("creates no invitation for an active account", async () => {
        const { context, admin } = await server();
        await seedMember(context, "member@example.com");
        const receipt = await putMember(context, admin, {
            email: "member@example.com",
            delivery: "email",
        });
        expect(receipt).toMatchObject({
            outcome: "already-active",
            emailSent: false,
            invitationUrl: null,
        });
        expect(context.email.sent).toEqual([]);
    });

    it("refuses members and invalid addresses", async () => {
        const { context } = await server();
        const member = await seedMember(context, "member@example.com");
        await expect(
            putMember(context, member, { email: "x@example.com", delivery: "link" }),
        ).rejects.toMatchObject({
            code: "auth.forbidden",
        });
        const admin = await getActiveMember(
            context,
            (await seedMember(context, "a2@example.com", "administrator")).memberId,
        );
        if (!admin) throw new Error("no admin");
        await expect(
            putMember(context, admin, { email: "not an address", delivery: "link" }),
        ).rejects.toMatchObject({
            code: "member.invalid-email",
        });
    });
});

describe("removeMember", () => {
    it("withdraws an invitation that was not accepted", async () => {
        const { context, admin } = await server();
        const receipt = await putMember(context, admin, {
            email: "new@example.com",
            delivery: "link",
        });
        const removal = await removeMember(context, admin, "NEW@example.com");
        expect(removal).toMatchObject({
            email: "new@example.com",
            outcome: "invitation-withdrawn",
        });
        expect((await inspectInvitation(context, tokenFromUrl(receipt.invitationUrl))).state).toBe(
            "withdrawn",
        );
        expect((await listMembers(context, admin, {})).items.map(entry => entry.email)).toEqual([
            "admin@example.com",
        ]);
    });

    it("disables an account and revokes everything it holds, in one step", async () => {
        const { context, admin } = await server();
        const member = await seedMember(context, "member@example.com");
        await holdingEverything(context, member);
        const removal = await removeMember(context, admin, "member@example.com");
        expect(removal).toEqual({
            email: "member@example.com",
            outcome: "account-disabled",
            revoked: {
                sessions: 1,
                oauthTokens: 0,
                updateCredentials: 1,
                grants: 1,
                pushSubscriptions: 1,
                launchReports: 1,
            },
        });
        const { db } = context.persistence;
        expect(await getActiveMember(context, member.memberId)).toBeNull();
        expect(await db.select().from(session)).toEqual([]);
        expect(await db.select().from(grants)).toEqual([]);
        expect(await db.select().from(pushSubscriptions)).toEqual([]);
        expect(await db.select().from(launchReports)).toEqual([]);
        const [credential] = await db
            .select()
            .from(updateCredentials)
            .where(eq(updateCredentials.id, "u1"));
        expect(credential?.revokedAt).toEqual(context.clock.now());
        expect(
            (await listMembers(context, admin, {})).items.find(
                entry => entry.email === "member@example.com",
            )?.state,
        ).toBe("disabled");
        expect((await removeMember(context, admin, "member@example.com")).outcome).toBe(
            "already-disabled",
        );
    });

    it("lets a re-invited disabled account join again with its member ID", async () => {
        const { context, admin } = await server();
        const member = await seedMember(context, "member@example.com");
        await removeMember(context, admin, "member@example.com");
        await putMember(context, admin, { email: "member@example.com", delivery: "email" });
        const joined = await acceptInvitation(context, {
            token: tokenFromEmail(context, "member@example.com"),
            name: "Back",
        });
        expect(joined.memberId).toBe(member.memberId);
        expect((await getActiveMember(context, member.memberId))?.name).toBe("Back");
    });

    it("never removes or demotes the last active administrator", async () => {
        const { context, admin } = await server();
        await expect(removeMember(context, admin, "admin@example.com")).rejects.toMatchObject({
            code: "member.last-administrator",
        });
        await expect(
            changeMember(context, admin, "admin@example.com", { role: "member" }),
        ).rejects.toMatchObject({
            code: "member.last-administrator",
        });
        const second = await seedMember(context, "second@example.com", "administrator");
        const results = await Promise.allSettled([
            removeMember(context, admin, "second@example.com"),
            removeMember(context, second, "admin@example.com"),
        ]);
        expect(results.filter(result => result.status === "fulfilled")).toHaveLength(1);
    });

    it("answers member.not-found for addresses that are not listed", async () => {
        const { context, admin } = await server();
        await expect(removeMember(context, admin, "nobody@example.com")).rejects.toMatchObject({
            code: "member.not-found",
        });
        await expect(
            changeMember(context, admin, "nobody@example.com", { role: "member" }),
        ).rejects.toMatchObject({
            code: "member.not-found",
        });
    });
});

describe("listMembers", () => {
    it("pages through the allow list with names and outstanding invitation expiry", async () => {
        const { context, admin } = await server();
        for (const name of ["b", "c", "d"])
            await putMember(context, admin, { email: `${name}@example.com`, delivery: "link" });
        const first = await listMembers(context, admin, { limit: 2 });
        expect(first.items.map(entry => entry.email)).toEqual([
            "admin@example.com",
            "b@example.com",
        ]);
        expect(first.items[0]).toMatchObject({
            state: "active",
            role: "administrator",
            name: "admin",
            invitationExpiresAt: null,
        });
        expect(first.items[1]?.invitationExpiresAt).toEqual(
            new Date(context.clock.now().getTime() + 7 * 24 * 3600 * 1000),
        );
        const second = await listMembers(context, admin, {
            limit: 2,
            cursor: first.nextCursor ?? undefined,
        });
        expect(second.items.map(entry => entry.email)).toEqual(["c@example.com", "d@example.com"]);
        expect(second.nextCursor).toBeNull();
        await expect(listMembers(context, admin, { cursor: "garbage" })).rejects.toMatchObject({
            code: "pagination.invalid-cursor",
        });
    });
});
