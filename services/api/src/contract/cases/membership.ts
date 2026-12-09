import { describe, expect, it } from "vitest";

import type { OpenServer } from "../index";

import { ADMIN_EMAIL } from "../harness";
import { signInNative } from "../oauth";
import { invitationToken } from "../server";

const DAY = 24 * 60 * 60 * 1000;
const DEVICE_TOKEN = "a".repeat(64);

export function membershipCases(open: OpenServer): void {
    describe("membership", () => {
        it("bootstraps only the configured administrator, through a mailed link", async () => {
            const server = await open();
            const stranger = await server
                .browser()
                .post("/api/auth/sign-in/magic-link", { email: "first@visitor.test" });
            expect(stranger.status).toBe(200);
            expect(server.emailsTo("first@visitor.test")).toHaveLength(0);

            const admin = await server.bootstrapAdministrator("Ada Admin");
            const me = await admin.browser.get("/api/me");
            expect(me.status).toBe(200);
            expect(await me.json()).toMatchObject({
                email: ADMIN_EMAIL,
                name: "Ada Admin",
                role: "administrator",
                initials: "AA",
                imageUrl: null,
            });
        });

        it("answers sign-in link requests identically for listed and unlisted addresses", async () => {
            const server = await open();
            const admin = await server.bootstrapAdministrator();
            await server.member(admin, "listed@example.test");
            const listed = await server
                .browser()
                .post("/api/auth/sign-in/magic-link", { email: "listed@example.test" });
            const unlisted = await server
                .browser()
                .post("/api/auth/sign-in/magic-link", { email: "unlisted@example.test" });
            expect(listed.status).toBe(unlisted.status);
            expect(await listed.json()).toEqual(await unlisted.json());
            expect(server.emailsTo("listed@example.test").length).toBeGreaterThan(0);
            expect(server.emailsTo("unlisted@example.test")).toHaveLength(0);
        });

        it("lets an invitation work only once, and only for its address", async () => {
            const server = await open();
            const admin = await server.bootstrapAdministrator();
            const token = await server.invitationLink(admin, "once@example.test");
            const first = await server.join(server.browser(), token, "Once");
            expect(first.email).toBe("once@example.test");
            const again = await server
                .browser()
                .post("/api/auth/invitation/accept", { token, name: "Twice" });
            expect(again.status).toBe(410);
            expect(await again.json()).toMatchObject({ code: "invitation.used" });
        });

        it("creates one account when two requests redeem one invitation at once", async () => {
            const server = await open();
            const admin = await server.bootstrapAdministrator();
            const token = await server.invitationLink(admin, "race@example.test");
            const results = await Promise.all(
                [1, 2, 3].map(() =>
                    server.browser().post("/api/auth/invitation/accept", { token, name: "Racer" }),
                ),
            );
            expect(results.filter(response => response.status === 200)).toHaveLength(1);
            const members = (await (await admin.browser.get("/api/members")).json()) as {
                items: { email: string; state: string }[];
            };
            expect(members.items.filter(entry => entry.email === "race@example.test")).toEqual([
                expect.objectContaining({ state: "active" }),
            ]);
        });

        it("expires invitations after 7 days and renews them only while the address is listed", async () => {
            const server = await open();
            const admin = await server.bootstrapAdministrator();
            const token = await server.invitationLink(admin, "late@example.test");
            server.harness.clock.advance(7 * DAY + 1000);
            const expired = await server
                .browser()
                .post("/api/auth/invitation/accept", { token, name: "Late" });
            expect(expired.status).toBe(410);
            expect(await expired.json()).toMatchObject({ code: "invitation.expired" });

            const renewed = await server.browser().post("/api/auth/invitation/renew", { token });
            expect(renewed.status).toBe(200);
            const fresh = invitationToken(server.lastEmailTo("late@example.test"));
            await server.join(server.browser(), fresh, "Late");

            const removedToken = await server.invitationLink(admin, "gone@example.test");
            expect((await admin.browser.delete("/api/members/gone%40example.test")).status).toBe(
                200,
            );
            const before = server.emailsTo("gone@example.test").length;
            const renewal = await server
                .browser()
                .post("/api/auth/invitation/renew", { token: removedToken });
            expect(renewal.status).toBe(200);
            expect(await renewal.json()).toEqual({ status: true });
            expect(server.emailsTo("gone@example.test")).toHaveLength(before);
        });

        it("makes an older invitation link unusable when a newer one is created", async () => {
            const server = await open();
            const admin = await server.bootstrapAdministrator();
            const older = await server.invitationLink(admin, "twice@example.test");
            const newer = await server.invitationLink(admin, "twice@example.test");
            const refused = await server
                .browser()
                .post("/api/auth/invitation/accept", { token: older, name: "Old" });
            expect(refused.status).toBe(410);
            expect(await refused.json()).toMatchObject({ code: "invitation.superseded" });
            await server.join(server.browser(), newer, "New");
        });

        it("matches addresses ignoring case and surrounding spaces, without duplicates", async () => {
            const server = await open();
            const admin = await server.bootstrapAdministrator();
            const first = await admin.browser.put(
                `/api/members/${encodeURIComponent("  Bob@Example.TEST ")}`,
                { delivery: "link" },
            );
            expect(first.status).toBe(200);
            const firstReceipt = (await first.json()) as {
                member: { email: string };
                outcome: string;
            };
            expect(firstReceipt).toMatchObject({
                member: { email: "bob@example.test" },
                outcome: "added",
            });
            const second = await admin.browser.put(
                `/api/members/${encodeURIComponent("BOB@example.test")}`,
                { delivery: "email" },
            );
            expect(await second.json()).toMatchObject({
                outcome: "invited-again",
                emailSent: true,
                invitationUrl: null,
            });
            const list = (await (await admin.browser.get("/api/members")).json()) as {
                items: { email: string }[];
            };
            expect(list.items.filter(entry => entry.email === "bob@example.test")).toHaveLength(1);
            const link = await server
                .browser()
                .post("/api/auth/sign-in/magic-link", { email: " BOB@EXAMPLE.test " });
            expect(link.status).toBe(200);
            expect(server.emailsTo("bob@example.test").length).toBeGreaterThanOrEqual(2);
        });

        it("emails an invitation by default and returns a link only when asked", async () => {
            const server = await open();
            const admin = await server.bootstrapAdministrator();
            const emailed = await admin.browser.put("/api/members/mail%40example.test", {
                delivery: "email",
            });
            expect(await emailed.json()).toMatchObject({
                emailSent: true,
                emailFailure: null,
                invitationUrl: null,
            });
            await server.join(
                server.browser(),
                invitationToken(server.lastEmailTo("mail@example.test")),
                "Mail",
            );

            server.harness.email.failing = true;
            const failed = await admin.browser.put("/api/members/down%40example.test", {
                delivery: "email",
            });
            expect(await failed.json()).toMatchObject({ emailSent: false, invitationUrl: null });
        });

        it("disables a removed member and revokes everything they held", async () => {
            const server = await open();
            const admin = await server.bootstrapAdministrator();
            const member = await server.member(admin, "leaving@example.test");
            const tokens = await signInNative(server, member.browser, "ios");
            const native = server.bearer(tokens.accessToken);
            const credential = await native.put("/api/clients/phone-1/update-credential");
            expect(credential.status).toBe(200);
            const { credential: updateCredential } = (await credential.json()) as {
                credential: string;
            };
            expect(
                (
                    await native.put("/api/clients/phone-1/push-subscription", {
                        token: DEVICE_TOKEN,
                        environment: "production",
                        topic: "dev.gotpkg.pkg",
                    })
                ).status,
            ).toBe(200);

            const removal = await admin.browser.delete("/api/members/leaving%40example.test");
            expect(removal.status).toBe(200);
            const receipt = (await removal.json()) as {
                outcome: string;
                revoked: Record<string, number>;
            };
            expect(receipt.outcome).toBe("account-disabled");
            expect(receipt.revoked.sessions).toBeGreaterThanOrEqual(1);
            expect(receipt.revoked.oauthTokens).toBeGreaterThanOrEqual(1);
            expect(receipt.revoked.updateCredentials).toBe(1);
            expect(receipt.revoked.pushSubscriptions).toBe(1);

            expect((await member.browser.get("/api/me")).status).toBe(401);
            expect((await native.get("/api/me")).status).toBe(401);
            const update = server.bearer(updateCredential);
            const check = await update.post("/api/updates/v1/check", {
                teamId: "PKGTEAM123",
                bundleId: "dev.gotpkg.pkg",
                version: "1.0",
                build: "1",
                osVersion: "27.0",
            });
            expect(check.status).toBe(401);
            const signIn = await server
                .browser()
                .post("/api/auth/sign-in/magic-link", { email: "leaving@example.test" });
            expect(signIn.status).toBe(200);
            const listed = (await (await admin.browser.get("/api/members")).json()) as {
                items: { email: string; state: string }[];
            };
            expect(listed.items).toContainEqual(
                expect.objectContaining({ email: "leaving@example.test", state: "disabled" }),
            );
        });

        it("withdraws a pending invitation when its address is removed", async () => {
            const server = await open();
            const admin = await server.bootstrapAdministrator();
            const token = await server.invitationLink(admin, "never@example.test");
            const removal = await admin.browser.delete("/api/members/never%40example.test");
            expect(await removal.json()).toMatchObject({ outcome: "invitation-withdrawn" });
            const accept = await server
                .browser()
                .post("/api/auth/invitation/accept", { token, name: "Never" });
            expect(accept.status).toBe(410);
            expect(await accept.json()).toMatchObject({ code: "invitation.withdrawn" });
        });

        it("keeps the last administrator", async () => {
            const server = await open();
            const admin = await server.bootstrapAdministrator();
            const removal = await admin.browser.delete(
                `/api/members/${encodeURIComponent(ADMIN_EMAIL)}`,
            );
            expect(removal.status).toBe(409);
            expect(await removal.json()).toMatchObject({ code: "member.last-administrator" });
            const demotion = await admin.browser.patch(
                `/api/members/${encodeURIComponent(ADMIN_EMAIL)}`,
                { role: "member" },
            );
            expect(demotion.status).toBe(409);
            const second = await server.member(admin, "second@example.test", "administrator");
            expect(
                (await second.browser.delete(`/api/members/${encodeURIComponent(ADMIN_EMAIL)}`))
                    .status,
            ).toBe(200);
        });

        it("lets only administrators manage the allow list", async () => {
            const server = await open();
            const admin = await server.bootstrapAdministrator();
            const member = await server.member(admin, "plain@example.test");
            expect((await member.browser.get("/api/members")).status).toBe(403);
            expect(
                (await member.browser.put("/api/members/x%40example.test", { delivery: "link" }))
                    .status,
            ).toBe(403);
            const promoted = await admin.browser.patch("/api/members/plain%40example.test", {
                role: "administrator",
            });
            expect(promoted.status).toBe(200);
            expect((await member.browser.get("/api/members")).status).toBe(200);
        });

        it("signs an invited address in with a sign-in link that accepts the invitation", async () => {
            const server = await open();
            const admin = await server.bootstrapAdministrator();
            await admin.browser.put("/api/members/lost%40example.test", { delivery: "link" });
            await server
                .browser()
                .post("/api/auth/sign-in/magic-link", { email: "lost@example.test" });
            const joined = await server.join(
                server.browser(),
                invitationToken(server.lastEmailTo("lost@example.test")),
                "Found",
            );
            expect(joined.email).toBe("lost@example.test");
        });
    });
}
