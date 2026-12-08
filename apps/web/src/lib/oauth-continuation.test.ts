import { describe, expect, test } from "vitest";

import { authorizationContinuationPath, isAuthorizationRequest } from "./oauth-continuation";

// Shaped like the query Better Auth's OAuth provider sends the login page: the original
// authorization request, plus its signature and bookkeeping.
const signed = new URLSearchParams([
    ["response_type", "code"],
    ["client_id", "pkg-ios"],
    ["redirect_uri", "pkg-store://oauth/callback"],
    ["state", "s1"],
    ["code_challenge", "abc"],
    ["code_challenge_method", "S256"],
    ["scope", "openid offline_access"],
    ["prompt", "login consent"],
    ["exp", "1800000000"],
    ["ba_iat", "1799999000000"],
    ["ba_param", "client_id"],
    ["ba_param", "code_challenge"],
    ["sig", "c2lnbmF0dXJl"],
]).toString();

describe("authorizationContinuationPath", () => {
    test("rebuilds the original authorization request without the signature or a login prompt", () => {
        const path = authorizationContinuationPath(`?${signed}`);
        const url = new URL(path!, "https://store.example");

        expect(url.pathname).toBe("/api/auth/oauth2/authorize");
        expect(Object.fromEntries(url.searchParams)).toEqual({
            response_type: "code",
            client_id: "pkg-ios",
            redirect_uri: "pkg-store://oauth/callback",
            state: "s1",
            code_challenge: "abc",
            code_challenge_method: "S256",
            scope: "openid offline_access",
            prompt: "consent",
        });
    });

    test("drops the prompt entirely when login was its only value", () => {
        const query = new URLSearchParams(signed);
        query.set("prompt", "login");
        const url = new URL(authorizationContinuationPath(query.toString())!, "https://s.example");

        expect(url.searchParams.has("prompt")).toBe(false);
    });

    test("is undefined for an ordinary sign-in", () => {
        expect(authorizationContinuationPath("?redirect=%2Fprofile")).toBeUndefined();
        expect(authorizationContinuationPath("")).toBeUndefined();
    });
});

describe("isAuthorizationRequest", () => {
    test("recognizes the signed query only", () => {
        expect(isAuthorizationRequest(`?${signed}`)).toBe(true);
        expect(isAuthorizationRequest("?client_id=pkg-ios")).toBe(false);
    });
});
