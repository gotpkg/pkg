import { createHash, randomBytes } from "node:crypto";

import { type Page, request as playwrightRequest } from "@playwright/test";

import { expect, test } from "./support/fixtures";
import { linkIn, mailCount, waitForMail } from "./support/mail";
import { ADMIN_EMAIL } from "./support/servers";

// The website's half of connecting pkg: the consent page, and a sign-in that continues an
// authorization request, including from a sign-in link opened in another browser. The test plays
// `pkg server login`: a loopback callback, PKCE, then the token exchange.

const CALLBACK = "http://127.0.0.1:47613/callback";

function pkce() {
    const verifier = randomBytes(32).toString("base64url");
    return { verifier, challenge: createHash("sha256").update(verifier).digest("base64url") };
}

async function authorizationUrl(page: Page, challenge: string, state: string): Promise<string> {
    const discovery = await (await page.request.get("/api/server")).json();
    const query = new URLSearchParams({
        response_type: "code",
        client_id: discovery.oauth.cli.clientId,
        redirect_uri: CALLBACK,
        state,
        code_challenge: challenge,
        code_challenge_method: "S256",
        scope: discovery.oauth.scopes.join(" "),
        resource: discovery.oauth.audience,
    });
    return `${discovery.oauth.authorizationEndpoint}?${query}`;
}

/**
 * Catches the browser's arrival at the client's loopback callback and returns its query. The
 * server's consent page answers with a redirect there, which routing cannot intercept, so the test
 * watches the request itself; nothing listens on the loopback port.
 */
function catchCallback(page: Page): () => Promise<URLSearchParams> {
    const arrival = page.waitForRequest(request => request.url().startsWith(CALLBACK));
    return async () => new URL((await arrival).url()).searchParams;
}

async function expectTokenWorks(page: Page, code: string, verifier: string) {
    const discovery = await (await page.request.get("/api/server")).json();
    // The CLI exchanges the code itself: no browser cookies, no browser headers.
    const cli = await playwrightRequest.newContext({ storageState: { cookies: [], origins: [] } });
    const token = await cli.post(discovery.oauth.tokenEndpoint, {
        form: {
            grant_type: "authorization_code",
            code,
            redirect_uri: CALLBACK,
            client_id: discovery.oauth.cli.clientId,
            code_verifier: verifier,
            resource: discovery.oauth.audience,
        },
    });
    expect(token.status(), await token.text()).toBe(200);
    const { access_token } = await token.json();
    const anonymous = await page.context().browser()!.newContext();
    const me = await anonymous.request.get("/api/me", {
        headers: { authorization: `Bearer ${access_token}` },
    });
    expect((await me.json()).email).toBe(ADMIN_EMAIL);
    await anonymous.close();
    await cli.dispose();
}

test.describe("with a session", () => {
    test.use({
        storageState: async ({}, use, testInfo) =>
            use(testInfo.project.metadata.adminState as string),
    });

    test("the consent page names the client, and allowing it returns a code for its PKCE challenge", async ({
        page,
        baseURL,
    }) => {
        const { verifier, challenge } = pkce();
        const callback = catchCallback(page);
        await page.goto(await authorizationUrl(page, challenge, "state-1"));

        await expect(page).toHaveURL(/\/oauth\/consent\?/);
        await expect(
            page.getByRole("heading", {
                name: `Allow pkg on the command line to use your account at ${new URL(baseURL!).host}?`,
            }),
        ).toBeVisible();
        await expect(page.getByText(`act as ${ADMIN_EMAIL}`)).toBeVisible();
        await page.getByRole("button", { name: "Allow", exact: true }).click();

        const query = await callback();
        expect(query.get("state")).toBe("state-1");
        await expectTokenWorks(page, query.get("code")!, verifier);
    });
});

test("a sign-in link opened in another browser continues the original authorization", async ({
    page,
    browser,
    harness,
    baseURL,
}) => {
    const { verifier, challenge } = pkce();
    await page.goto(await authorizationUrl(page, challenge, "state-2"));
    await expect(page).toHaveURL(/\/sign-in\?/);
    await expect(
        page.getByText(
            `Sign in to connect pkg on the command line to the server at ${new URL(baseURL!).host}.`,
        ),
    ).toBeVisible();

    const before = await mailCount(harness, ADMIN_EMAIL);
    const form = page.getByRole("region", { name: "Email me a sign-in link" });
    await form.getByLabel("Email address").fill(ADMIN_EMAIL);
    await form.getByRole("button", { name: "Email me a link" }).click();
    const link = linkIn(await waitForMail(harness, ADMIN_EMAIL, before), baseURL!);

    // Mail opens the link in a browser that has never seen this authorization.
    const other = await (await browser.newContext()).newPage();
    const callback = catchCallback(other);
    await other.goto(link);
    await expect(other).toHaveURL(/\/oauth\/consent\?/);
    await other.getByRole("button", { name: "Allow", exact: true }).click();

    const query = await callback();
    expect(query.get("state")).toBe("state-2");
    await expectTokenWorks(other, query.get("code")!, verifier);
    await other.context().close();
});
