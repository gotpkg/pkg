import type { Client, TestServer } from "./server";

import { OAUTH_CLIENTS } from "../auth/constants";
import { PKG_SERVER_ORIGIN } from "./harness";
import { expectStatus } from "./server";

export type NativeClient = keyof typeof OAUTH_CLIENTS;

export type TokenSet = { accessToken: string; refreshToken: string };

export type AuthorizationRequest = {
    client: NativeClient;
    redirectUri: string;
    state: string;
    verifier: string;
    url: string;
};

const AUDIENCE = `${PKG_SERVER_ORIGIN}/api`;

/** An authorization request as pkg (iOS) or `pkg server login` would start one. */
export async function authorizationRequest(
    client: NativeClient,
    overrides: Record<string, string> = {},
): Promise<AuthorizationRequest> {
    const verifier = randomText();
    const state = randomText();
    const registered = OAUTH_CLIENTS[client];
    const redirectUri =
        client === "cli" ? "http://127.0.0.1:53682/callback" : registered.redirectUri;
    const parameters = new URLSearchParams({
        response_type: "code",
        client_id: registered.clientId,
        redirect_uri: redirectUri,
        scope: "server offline_access",
        state,
        code_challenge: await challengeOf(verifier),
        code_challenge_method: "S256",
        resource: AUDIENCE,
        ...overrides,
    });
    return {
        client,
        redirectUri: parameters.get("redirect_uri") ?? redirectUri,
        state,
        verifier,
        url: `/api/auth/oauth2/authorize?${parameters.toString()}`,
    };
}

/**
 * Runs the authorization in a signed-in browser up to the redirect back to the client: the
 * authorize request, the consent page's approval, and the callback URL that carries the code.
 */
export async function approve(browser: Client, request: AuthorizationRequest): Promise<URL> {
    const authorized = await browser.get(request.url);
    expectStatus(authorized, 302);
    const consentPage = new URL(authorized.headers.get("Location") ?? "", PKG_SERVER_ORIGIN);
    if (consentPage.pathname !== "/oauth/consent") {
        throw new Error(`Expected the consent page, got ${consentPage.pathname}`);
    }
    const consent = await browser.post("/api/auth/oauth2/consent", {
        accept: true,
        oauth_query: consentPage.search.slice(1),
    });
    expectStatus(consent, 200);
    const { url } = (await consent.json()) as { url: string };
    return new URL(url);
}

/** Exchanges a callback's code at the token endpoint, as the native client does. */
export function exchange(
    server: TestServer,
    request: AuthorizationRequest,
    code: string,
    extra: Record<string, string> = {},
) {
    return tokenRequest(server, {
        grant_type: "authorization_code",
        code,
        redirect_uri: request.redirectUri,
        client_id: OAUTH_CLIENTS[request.client].clientId,
        code_verifier: request.verifier,
        resource: AUDIENCE,
        ...extra,
    });
}

export function refresh(server: TestServer, client: NativeClient, refreshToken: string) {
    return tokenRequest(server, {
        grant_type: "refresh_token",
        refresh_token: refreshToken,
        client_id: OAUTH_CLIENTS[client].clientId,
        resource: AUDIENCE,
    });
}

export function tokenRequest(server: TestServer, form: Record<string, string>) {
    return server.fetch(
        new Request(`${PKG_SERVER_ORIGIN}/api/auth/oauth2/token`, {
            method: "POST",
            headers: { "Content-Type": "application/x-www-form-urlencoded" },
            body: new URLSearchParams(form),
        }),
    );
}

/** The whole flow for a signed-in browser: the tokens a native client ends up holding. */
export async function signInNative(
    server: TestServer,
    browser: Client,
    client: NativeClient = "ios",
): Promise<TokenSet> {
    const request = await authorizationRequest(client);
    const callback = await approve(browser, request);
    const code = callback.searchParams.get("code");
    if (code === null) {
        throw new Error("The callback carries no code");
    }
    const response = await exchange(server, request, code);
    expectStatus(response, 200);
    const tokens = (await response.json()) as { access_token: string; refresh_token: string };
    return { accessToken: tokens.access_token, refreshToken: tokens.refresh_token };
}

async function challengeOf(verifier: string): Promise<string> {
    const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier));
    return base64url(new Uint8Array(digest));
}

function randomText(): string {
    return base64url(crypto.getRandomValues(new Uint8Array(32)));
}

function base64url(bytes: Uint8Array): string {
    return btoa(String.fromCharCode(...bytes))
        .replaceAll("+", "-")
        .replaceAll("/", "_")
        .replaceAll("=", "");
}
