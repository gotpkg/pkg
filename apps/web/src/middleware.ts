import { defineMiddleware } from "astro:middleware";

import { getMe, type Me } from "./api/generated";
import type { Client } from "./api/generated/client";
import { hasProblemCode, problemMessage } from "./lib/problems";
import { createRequestApi } from "./server/request-api";

/** Pages a visitor without a session may open (README "Before sign-in"). */
const PUBLIC_PAGES: Record<string, true> = {
    "/sign-in": true,
    "/join": true,
    "/reset-password": true,
};

/**
 * Gives every page the API as its visitor (`locals.api`) and the signed-in member, or null
 * (`locals.member`). Sends a visitor without a session from any other page to sign in, and passes
 * on every cookie the API set while the page was handled.
 */
export const onRequest = defineMiddleware(async (context, next) => {
    const api = createRequestApi(context.locals.page, context.request);
    context.locals.api = api;
    context.locals.member = await signedInMember(api.client);
    const { pathname, search } = context.url;
    const response =
        context.locals.member === null && PUBLIC_PAGES[pathname] !== true
            ? toSignIn(context.request.method, `${pathname}${search}`)
            : await next();
    return withCookies(response, api.setCookies);
});

/**
 * Sends a visitor without a session to sign in and come back. A form posted after the session
 * ended goes there as a GET (303), not posted again (307).
 */
function toSignIn(method: string, target: string): Response {
    const status = method === "GET" || method === "HEAD" ? 307 : 303;
    return new Response(null, {
        status,
        headers: { location: `/sign-in?${new URLSearchParams({ redirect: target })}` },
    });
}

async function signedInMember(client: Client): Promise<Me | null> {
    const { data, error, response } = await getMe({ client });
    if (data !== undefined) {
        return data;
    }
    // No session, or a disabled member, who is signed out as if they had none.
    if (response?.status === 401 || hasProblemCode(error, "member.inactive")) {
        return null;
    }
    throw new Error(`The store API refused GET /api/me: ${problemMessage(error)}`);
}

function withCookies(response: Response, setCookies: readonly string[]): Response {
    if (setCookies.length === 0) {
        return response;
    }
    const headers = new Headers(response.headers);
    for (const value of setCookies) {
        headers.append("set-cookie", value);
    }
    return new Response(response.body, {
        status: response.status,
        statusText: response.statusText,
        headers,
    });
}
