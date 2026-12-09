import { describe, expect, it } from "vitest";

import { testContext } from "../../test/context";
import { seedMember, tokenFromEmail, tokenFromUrl } from "../../test/members";
import { acceptInvitation, inspectInvitation, invitationUrl } from "./invitations";
import { getActiveMember } from "./members";
import { putMember } from "./members";
import { removeMember } from "./removal";
import { ensureBootstrapAdministrator, renewInvitation, requestSignInLink } from "./sign-in";

const day = 24 * 60 * 60 * 1000;

async function invited(email = "Friend@Example.com ") {
    const context = await testContext();
    const admin = await seedMember(context, "admin@example.com", "administrator");
    const receipt = await putMember(context, admin, { email, delivery: "link" });
    return { context, admin, token: tokenFromUrl(receipt.invitationUrl) };
}

describe("invitationUrl", () => {
    it("carries the token in the fragment, which browsers never send to servers", () => {
        expect(invitationUrl("https://server.example.com", "abc")).toBe(
            "https://server.example.com/join#token=abc",
        );
    });
});

describe("acceptInvitation", () => {
    it("creates the account for the invited address, activates it and uses the link up", async () => {
        const { context, token } = await invited();
        expect(await inspectInvitation(context, token)).toMatchObject({
            state: "valid",
            email: "friend@example.com",
        });
        const joined = await acceptInvitation(context, { token, name: "  Friend  " });
        expect(joined).toMatchObject({ email: "friend@example.com", role: "member" });
        expect(await getActiveMember(context, joined.memberId)).toEqual({
            memberId: joined.memberId,
            email: "friend@example.com",
            name: "Friend",
            role: "member",
        });
        await expect(acceptInvitation(context, { token, name: "Again" })).rejects.toMatchObject({
            code: "invitation.used",
        });
        expect((await inspectInvitation(context, token)).state).toBe("used");
    });

    it("lets exactly one of concurrent acceptances succeed", async () => {
        const { context, token } = await invited();
        const results = await Promise.allSettled([
            acceptInvitation(context, { token, name: "One" }),
            acceptInvitation(context, { token, name: "Two" }),
            acceptInvitation(context, { token, name: "Three" }),
        ]);
        expect(results.filter(result => result.status === "fulfilled")).toHaveLength(1);
        const refusals = results.flatMap(result =>
            result.status === "rejected" ? [result.reason.code] : [],
        );
        expect(refusals).toEqual(["invitation.used", "invitation.used"]);
    });

    it("stops working after 7 days", async () => {
        const { context, token } = await invited();
        context.clock.advance(7 * day);
        await expect(acceptInvitation(context, { token, name: "Late" })).rejects.toMatchObject({
            code: "invitation.expired",
        });
        expect(await inspectInvitation(context, token)).toMatchObject({
            state: "expired",
            email: "friend@example.com",
        });
    });

    it("stops working once a newer link replaces it", async () => {
        const { context, admin, token } = await invited();
        const again = await putMember(context, admin, {
            email: "friend@example.com",
            delivery: "link",
        });
        expect(again.outcome).toBe("invited-again");
        await expect(acceptInvitation(context, { token, name: "Old" })).rejects.toMatchObject({
            code: "invitation.superseded",
        });
        const joined = await acceptInvitation(context, {
            token: tokenFromUrl(again.invitationUrl),
            name: "New",
        });
        expect(joined.email).toBe("friend@example.com");
    });

    it("refuses unknown tokens and a missing name", async () => {
        const { context, token } = await invited();
        await expect(
            acceptInvitation(context, { token: "unknown", name: "X" }),
        ).rejects.toMatchObject({
            code: "invitation.not-found",
        });
        expect(await inspectInvitation(context, "unknown")).toEqual({
            state: "not-found",
            email: null,
            expiresAt: null,
        });
        await expect(acceptInvitation(context, { token, name: "   " })).rejects.toMatchObject({
            code: "member.name-required",
        });
    });
});

describe("renewInvitation", () => {
    it("emails a fresh link for an expired one while the address stays listed", async () => {
        const { context, token } = await invited();
        context.clock.advance(8 * day);
        await renewInvitation(context, token);
        const fresh = tokenFromEmail(context, "friend@example.com");
        expect(fresh).not.toBe(token);
        expect((await inspectInvitation(context, fresh)).state).toBe("valid");
    });

    it("sends nothing for unknown tokens or used links, with the same outcome", async () => {
        const { context, token } = await invited();
        await acceptInvitation(context, { token, name: "Friend" });
        await expect(renewInvitation(context, token)).resolves.toBeUndefined();
        await expect(renewInvitation(context, "unknown")).resolves.toBeUndefined();
        expect(context.email.sent).toEqual([]);
    });

    it("renews only expired links: never a superseded one, whose newer link keeps working", async () => {
        const { context, admin, token } = await invited();
        const newer = await putMember(context, admin, {
            email: "friend@example.com",
            delivery: "link",
        });
        context.clock.advance(day);
        await renewInvitation(context, token);
        expect(context.email.sent).toEqual([]);
        const newerToken = tokenFromUrl(newer.invitationUrl);
        expect((await inspectInvitation(context, newerToken)).state).toBe("valid");
        expect((await acceptInvitation(context, { token: newerToken, name: "Friend" })).email).toBe(
            "friend@example.com",
        );
    });

    it("never renews a withdrawn link, even after the address is invited again", async () => {
        const { context, admin, token } = await invited();
        await removeMember(context, admin, "friend@example.com");
        const again = await putMember(context, admin, {
            email: "friend@example.com",
            delivery: "link",
        });
        await renewInvitation(context, token);
        expect(context.email.sent).toEqual([]);
        expect((await inspectInvitation(context, tokenFromUrl(again.invitationUrl))).state).toBe(
            "valid",
        );
    });
});

describe("requestSignInLink", () => {
    it("answers active members with a magic link and invited addresses with a short-lived invitation", async () => {
        const { context } = await invited();
        const member = await seedMember(context, "member@example.com");
        expect(await requestSignInLink(context, " MEMBER@example.com")).toEqual({
            action: "magic-link",
            memberId: member.memberId,
        });
        expect(await requestSignInLink(context, "friend@example.com")).toEqual({
            action: "invitation",
            emailSent: true,
        });
        const token = tokenFromEmail(context, "friend@example.com");
        expect((await inspectInvitation(context, token)).expiresAt).toEqual(
            new Date(context.clock.now().getTime() + 10 * 60 * 1000),
        );
    });

    it("sends nothing to addresses that are not listed", async () => {
        const { context } = await invited();
        expect(await requestSignInLink(context, "stranger@example.com")).toEqual({
            action: "none",
        });
        expect(context.email.sent).toEqual([]);
    });
});

describe("ensureBootstrapAdministrator", () => {
    it("lists the configured address as an invited administrator once", async () => {
        const context = await testContext();
        await ensureBootstrapAdministrator(context);
        await ensureBootstrapAdministrator(context);
        expect(await requestSignInLink(context, "admin@example.com")).toEqual({
            action: "invitation",
            emailSent: true,
        });
        const joined = await acceptInvitation(context, {
            token: tokenFromEmail(context, "admin@example.com"),
            name: "Admin",
        });
        expect(joined.role).toBe("administrator");
    });

    it("leaves a server that already has an administrator alone", async () => {
        const context = await testContext();
        await seedMember(context, "other-admin@example.com", "administrator");
        await ensureBootstrapAdministrator(context);
        expect(await requestSignInLink(context, "admin@example.com")).toEqual({ action: "none" });
    });
});
