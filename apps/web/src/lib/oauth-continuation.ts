// Better Auth's OAuth provider sends the login page the original authorization request plus a
// signature (`sig`, `exp` and `ba_*` bookkeeping). Its browser client attaches that signed query to
// every sign-in request from the page, so passkey, password and invitation sign-ins continue the
// authorization by themselves. A sign-in link is different: it may open in another browser, which
// has no such page. It therefore carries the original request as its callback, and that browser,
// once signed in, asks the authorization endpoint again.

const SIGNATURE_PARAMETERS = new Set(["sig", "exp", "ba_iat", "ba_pl", "ba_param"]);

/** Whether a login page's query is a signed authorization request. */
export function isAuthorizationRequest(search: string): boolean {
    const query = new URLSearchParams(search);
    return query.has("sig") && query.has("client_id");
}

/** The authorization endpoint's URL for the request a login page was given, as a same-origin path. */
export function authorizationContinuationPath(search: string): string | undefined {
    if (!isAuthorizationRequest(search)) {
        return undefined;
    }
    const original = new URLSearchParams();
    for (const [key, value] of new URLSearchParams(search)) {
        if (SIGNATURE_PARAMETERS.has(key)) {
            continue;
        }
        if (key === "prompt") {
            // The person has just signed in; asking them to again would loop back to this page.
            const prompts = value.split(" ").filter(prompt => prompt !== "" && prompt !== "login");
            if (prompts.length > 0) {
                original.append(key, prompts.join(" "));
            }
            continue;
        }
        original.append(key, value);
    }
    return `/api/auth/oauth2/authorize?${original}`;
}
