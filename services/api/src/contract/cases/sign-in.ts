import { session } from "@gotpkg/server-core/db";
import { eq } from "drizzle-orm";
import { describe, expect, it, vi } from "vitest";

import type { OpenServer } from "../index";

import { SoftwareAuthenticator } from "../authenticator";
import { PKG_SERVER_ORIGIN } from "../harness";
import { signInLink } from "../server";

export function signInCases(open: OpenServer): void {
    describe("sign-in links and passkeys", () => {
        it("signs an active member in with a sign-in link that works once", async () => {
            const server = await open();
            const admin = await server.bootstrapAdministrator();
            await server.member(admin, "link@example.test");
            await server.browser().post("/api/auth/sign-in/magic-link", {
                email: "link@example.test",
                callbackURL: "/apps",
            });
            const link = signInLink(server.lastEmailTo("link@example.test"));
            const browser = server.browser();
            const opened = await browser.get(link.pathname + link.search);
            expect(opened.status).toBe(302);
            expect(opened.headers.get("Location")).toBe(`${PKG_SERVER_ORIGIN}/apps`);
            expect((await browser.get("/api/me")).status).toBe(200);

            const replay = server.browser();
            await replay.get(link.pathname + link.search);
            expect(replay.hasSession()).toBe(false);
        });

        it("makes an older sign-in link unusable once a newer one is sent", async () => {
            const server = await open();
            const admin = await server.bootstrapAdministrator();
            await server.member(admin, "newer@example.test");
            await server
                .browser()
                .post("/api/auth/sign-in/magic-link", { email: "newer@example.test" });
            const older = signInLink(server.lastEmailTo("newer@example.test"));
            await server
                .browser()
                .post("/api/auth/sign-in/magic-link", { email: "newer@example.test" });
            const newer = signInLink(server.lastEmailTo("newer@example.test"));
            const stale = server.browser();
            await stale.get(older.pathname + older.search);
            expect(stale.hasSession()).toBe(false);
            const fresh = server.browser();
            await fresh.get(newer.pathname + newer.search);
            expect(fresh.hasSession()).toBe(true);
        });

        it("lets an expired sign-in link create no session", async () => {
            const server = await open();
            const admin = await server.bootstrapAdministrator();
            await server.member(admin, "slow@example.test");
            await server
                .browser()
                .post("/api/auth/sign-in/magic-link", { email: "slow@example.test" });
            const link = signInLink(server.lastEmailTo("slow@example.test"));
            // Better Auth stamps and checks sign-in links with the system clock.
            vi.useFakeTimers({ toFake: ["Date"], now: Date.now() + 10 * 60 * 1000 + 1000 });
            try {
                const late = server.browser();
                await late.get(link.pathname + link.search);
                expect(late.hasSession()).toBe(false);
            } finally {
                vi.useRealTimers();
            }
            const after = server.browser();
            await after.get(link.pathname + link.search);
            expect(after.hasSession()).toBe(false);
        });

        it("refuses sign-in link redirects to other origins", async () => {
            const server = await open();
            const admin = await server.bootstrapAdministrator();
            await server.member(admin, "redirect@example.test");
            for (const callbackURL of [
                "https://evil.example/steal",
                "//evil.example",
                "/\\evil.example",
            ]) {
                const response = await server.browser().post("/api/auth/sign-in/magic-link", {
                    email: "redirect@example.test",
                    callbackURL,
                });
                expect([400, 403], callbackURL).toContain(response.status);
            }
        });

        it("sends a disabled member no sign-in link", async () => {
            const server = await open();
            const admin = await server.bootstrapAdministrator();
            await server.member(admin, "off@example.test");
            await admin.browser.delete("/api/members/off%40example.test");
            const before = server.emailsTo("off@example.test").length;
            const response = await server
                .browser()
                .post("/api/auth/sign-in/magic-link", { email: "off@example.test" });
            expect(response.status).toBe(200);
            expect(server.emailsTo("off@example.test")).toHaveLength(before);
        });

        it("registers a passkey only from a recent sign-in, then signs in with it", async () => {
            const server = await open();
            const admin = await server.bootstrapAdministrator();
            const authenticator = new SoftwareAuthenticator(PKG_SERVER_ORIGIN);
            const options = await admin.browser.get("/api/auth/passkey/generate-register-options");
            expect(options.status).toBe(200);
            const verified = await admin.browser.post("/api/auth/passkey/verify-registration", {
                response: await authenticator.register(await options.json()),
            });
            expect(verified.status).toBe(200);

            const browser = server.browser();
            const challenge = await browser.get("/api/auth/passkey/generate-authenticate-options");
            const signedIn = await browser.post("/api/auth/passkey/verify-authentication", {
                response: await authenticator.authenticate(await challenge.json()),
            });
            expect(signedIn.status).toBe(200);
            expect((await browser.get("/api/me")).status).toBe(200);

            await server.harness.context.persistence.db
                .update(session)
                .set({ createdAt: new Date(Date.now() - 60 * 60 * 1000) })
                .where(eq(session.userId, admin.memberId));
            const stale = await admin.browser.get("/api/auth/passkey/generate-register-options");
            expect(stale.status).toBe(403);
            expect(await stale.json()).toMatchObject({ code: "SESSION_NOT_FRESH" });
        });

        it("offers no Better Auth endpoint the server does not use", async () => {
            const server = await open();
            const client = server.browser();
            for (const [method, path] of [
                ["POST", "/api/auth/sign-up/email"],
                ["POST", "/api/auth/update-user"],
                ["POST", "/api/auth/change-email"],
                ["POST", "/api/auth/delete-user"],
                ["POST", "/api/auth/two-factor/verify-backup-code"],
                ["POST", "/api/auth/two-factor/send-otp"],
                ["POST", "/api/auth/oauth2/register"],
                ["POST", "/api/auth/oauth2/create-client"],
                ["GET", "/api/auth/oauth2/get-clients"],
                ["POST", "/api/auth/sign-in/social"],
            ] as const) {
                const response = await client.request(
                    method,
                    path,
                    method === "POST" ? { json: {} } : {},
                );
                expect(response.status, path).toBe(404);
            }
        });
    });
}
