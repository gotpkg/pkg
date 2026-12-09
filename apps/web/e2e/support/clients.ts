import { createHash, randomBytes } from "node:crypto";

import { type APIRequestContext, expect, request, type TestInfo } from "@playwright/test";

import type { Harness } from "./servers";

/** API calls as the administrator the bootstrap step signed in. */
export function adminApi(baseURL: string, testInfo: TestInfo): Promise<APIRequestContext> {
    return request.newContext({
        baseURL,
        storageState: testInfo.project.metadata.adminState as string,
    });
}

/** API calls with no cookie: a native client or a script, authenticated by its bearer alone. */
export function bearerApi(baseURL: string, token: string): Promise<APIRequestContext> {
    return request.newContext({
        baseURL,
        storageState: { cookies: [], origins: [] },
        extraHTTPHeaders: { authorization: `Bearer ${token}` },
    });
}

/** The parameters of a login or consent page's query that Better Auth signed. */
function signedQuery(search: string): string {
    const query = new URLSearchParams(search);
    const names = new Set(query.getAll("ba_param"));
    const signed = new URLSearchParams();
    for (const [key, value] of query) {
        if (key === "sig" || key === "ba_param" || names.has(key)) {
            signed.append(key, value);
        }
    }
    return signed.toString();
}

/**
 * Signs pkg on iPhone (`pkg-ios`) in as the member `member` acts for, the way the app does it in
 * its browser sheet: an authorization request with PKCE, the member's consent, then the code
 * exchange. Returns the access token.
 */
export async function pkgIosAccessToken(
    member: APIRequestContext,
    baseURL: string,
): Promise<string> {
    const discovery = await (await member.get("/api/server")).json();
    const verifier = randomBytes(32).toString("base64url");
    const authorize = new URL(discovery.oauth.authorizationEndpoint);
    authorize.search = new URLSearchParams({
        response_type: "code",
        client_id: discovery.oauth.ios.clientId,
        redirect_uri: discovery.oauth.ios.redirectUri,
        state: randomBytes(8).toString("hex"),
        code_challenge: createHash("sha256").update(verifier).digest("base64url"),
        code_challenge_method: "S256",
        scope: discovery.oauth.scopes.join(" "),
        resource: discovery.oauth.audience,
    }).toString();
    // As the app's browser sheet navigates: the server answers with a redirect to its consent page.
    const toConsent = await member.get(authorize.href, {
        maxRedirects: 0,
        headers: { accept: "text/html", "sec-fetch-mode": "navigate" },
    });
    expect(toConsent.status(), await toConsent.text()).toBe(302);
    const consentPage = new URL(toConsent.headers().location!, baseURL);
    expect(consentPage.pathname).toBe("/oauth/consent");

    const consent = await member.post("/api/auth/oauth2/consent", {
        data: { accept: true, oauth_query: signedQuery(consentPage.search) },
        headers: { origin: baseURL },
    });
    expect(consent.status(), await consent.text()).toBe(200);
    const code = new URL((await consent.json()).url).searchParams.get("code")!;

    const app = await request.newContext({ storageState: { cookies: [], origins: [] } });
    const token = await app.post(discovery.oauth.tokenEndpoint, {
        form: {
            grant_type: "authorization_code",
            code,
            redirect_uri: discovery.oauth.ios.redirectUri,
            client_id: discovery.oauth.ios.clientId,
            code_verifier: verifier,
            resource: discovery.oauth.audience,
        },
    });
    expect(token.status(), await token.text()).toBe(200);
    const { access_token } = await token.json();
    await app.dispose();
    return access_token as string;
}

/**
 * Runs the server's scheduled jobs now on workerd, as its cron trigger would. The Node server's
 * scheduler drains the outbox every 15 seconds by itself.
 */
export async function runScheduledJobs(harness: Harness, api: APIRequestContext): Promise<void> {
    if (harness === "workerd") {
        expect((await api.get("/cdn-cgi/local/scheduled")).ok()).toBe(true);
    }
}
