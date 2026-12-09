import { describe, expect, it } from "vitest";

import { signInOutcome } from "./sign-in-outcome";

describe("signInOutcome", () => {
    it("continues an authorization request at the URL Better Auth names", () => {
        expect(
            signInOutcome({ data: { redirect: true, url: "/oauth/consent?client_id=pkg-ios" } }),
        ).toEqual({ kind: "continue", url: "/oauth/consent?client_id=pkg-ios" });
    });

    it("asks for the authenticator code after a correct password", () => {
        expect(signInOutcome({ data: { twoFactorRedirect: true } })).toEqual({
            kind: "needs-code",
        });
    });

    it("is signed in by any other answer", () => {
        expect(signInOutcome({ data: { redirect: false, token: "t", user: {} } })).toEqual({
            kind: "signed-in",
        });
    });

    it("is refused with the API's message", () => {
        expect(signInOutcome({ error: { message: "Invalid email or password" } })).toEqual({
            kind: "refused",
            message: "Invalid email or password",
        });
    });
});
