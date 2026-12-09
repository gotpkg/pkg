import { describe, expect, it } from "vitest";

import type { OpenServer } from "../index";
import type { Client, SignedIn, TestServer } from "../server";

import { totpCode } from "../totp";

const PASSWORD = "correct horse battery staple";

/** Enrolls and verifies TOTP for a fresh session, then adds a password; returns the TOTP URI. */
async function enrollPassword(member: SignedIn, username?: string): Promise<string> {
    const enabled = await member.browser.post("/api/auth/two-factor/enable", {});
    expect(enabled.status).toBe(200);
    const { totpURI } = (await enabled.json()) as { totpURI: string };
    const verified = await member.browser.post("/api/auth/two-factor/verify-totp", {
        code: await totpCode(totpURI),
    });
    expect(verified.status).toBe(200);
    const added = await member.browser.post("/api/auth/password/set", {
        password: PASSWORD,
        ...(username === undefined ? {} : { username }),
    });
    expect(added.status).toBe(200);
    return totpURI;
}

async function passwordSignIn(
    server: TestServer,
    email: string,
    password = PASSWORD,
): Promise<{ browser: Client; response: Response }> {
    const browser = server.browser();
    const response = await browser.post("/api/auth/sign-in/email", { email, password });
    return { browser, response };
}

export function passwordCases(open: OpenServer): void {
    describe("password with mandatory TOTP", () => {
        it("adds a password only after a TOTP authenticator is verified", async () => {
            const server = await open();
            const admin = await server.bootstrapAdministrator();
            const member = await server.member(admin, "pw@example.test");
            const early = await member.browser.post("/api/auth/password/set", {
                password: PASSWORD,
            });
            expect(early.status).toBe(403);
            expect(await early.json()).toMatchObject({ code: "TOTP_REQUIRED" });

            const enabled = await member.browser.post("/api/auth/two-factor/enable", {});
            expect(enabled.status).toBe(200);
            const unverified = await member.browser.post("/api/auth/password/set", {
                password: PASSWORD,
            });
            expect(unverified.status).toBe(403);
        });

        it("never grants a session for a password alone", async () => {
            const server = await open();
            const admin = await server.bootstrapAdministrator();
            const member = await server.member(admin, "two@example.test");
            const uri = await enrollPassword(member, "two_steps");

            for (const attempt of [
                (browser: Client) =>
                    browser.post("/api/auth/sign-in/email", {
                        email: "two@example.test",
                        password: PASSWORD,
                    }),
                (browser: Client) =>
                    browser.post("/api/auth/sign-in/username", {
                        username: "two_steps",
                        password: PASSWORD,
                    }),
            ]) {
                const browser = server.browser();
                const challenged = await attempt(browser);
                expect(challenged.status).toBe(200);
                expect(await challenged.json()).toMatchObject({ twoFactorRedirect: true });
                expect(browser.hasSession()).toBe(false);
                expect((await browser.get("/api/me")).status).toBe(401);

                const trusted = await browser.post("/api/auth/two-factor/verify-totp", {
                    code: await totpCode(uri),
                    trustDevice: true,
                });
                expect(trusted.status).toBe(400);
                const verified = await browser.post("/api/auth/two-factor/verify-totp", {
                    code: await totpCode(uri),
                });
                expect(verified.status).toBe(200);
                expect((await browser.get("/api/me")).status).toBe(200);
            }
        });

        it("refuses a wrong TOTP code and offers no backup-code or email-code path", async () => {
            const server = await open();
            const admin = await server.bootstrapAdministrator();
            const member = await server.member(admin, "codes@example.test");
            await enrollPassword(member);
            const { browser } = await passwordSignIn(server, "codes@example.test");
            expect(
                (await browser.post("/api/auth/two-factor/verify-totp", { code: "000000" })).status,
            ).toBe(401);
            expect(
                (
                    await browser.post("/api/auth/two-factor/verify-backup-code", {
                        code: "anything",
                    })
                ).status,
            ).toBe(404);
            expect((await browser.post("/api/auth/two-factor/send-otp", {})).status).toBe(404);
            expect(browser.hasSession()).toBe(false);
        });

        it("makes password sign-in fail like a wrong password once TOTP is disabled", async () => {
            const server = await open();
            const admin = await server.bootstrapAdministrator();
            const member = await server.member(admin, "off@example.test");
            await enrollPassword(member);
            const disabled = await member.browser.post("/api/auth/two-factor/disable", {
                password: PASSWORD,
            });
            expect(disabled.status).toBe(200);
            const right = await passwordSignIn(server, "off@example.test");
            const wrong = await passwordSignIn(
                server,
                "off@example.test",
                "not the password at all",
            );
            expect(right.response.status).toBe(wrong.response.status);
            expect(await right.response.json()).toEqual(await wrong.response.json());
            expect(right.browser.hasSession()).toBe(false);
        });

        it("resets a password by email, revoking sessions and keeping TOTP", async () => {
            const server = await open();
            const admin = await server.bootstrapAdministrator();
            const member = await server.member(admin, "reset@example.test");
            const uri = await enrollPassword(member);
            const requested = await server.browser().post("/api/auth/request-password-reset", {
                email: "reset@example.test",
                redirectTo: "/reset-password",
            });
            expect(requested.status).toBe(200);
            const message = server.lastEmailTo("reset@example.test");
            const token = /reset-password\/([A-Za-z0-9_-]+)/.exec(message.text)?.[1];
            expect(token).toBeDefined();
            const reset = await server
                .browser()
                .post("/api/auth/reset-password", { token, newPassword: "a brand new passphrase" });
            expect(reset.status).toBe(200);
            expect((await member.browser.get("/api/me")).status).toBe(401);

            const { browser, response } = await passwordSignIn(
                server,
                "reset@example.test",
                "a brand new passphrase",
            );
            expect(await response.json()).toMatchObject({ twoFactorRedirect: true });
            expect(
                (
                    await browser.post("/api/auth/two-factor/verify-totp", {
                        code: await totpCode(uri),
                    })
                ).status,
            ).toBe(200);
        });

        it("sends no reset link to a member without a password", async () => {
            const server = await open();
            const admin = await server.bootstrapAdministrator();
            await server.member(admin, "nopw@example.test");
            const before = server.emailsTo("nopw@example.test").length;
            const response = await server.browser().post("/api/auth/request-password-reset", {
                email: "nopw@example.test",
                redirectTo: "/reset-password",
            });
            expect(response.status).toBe(200);
            expect(server.emailsTo("nopw@example.test")).toHaveLength(before);
        });
    });
}
