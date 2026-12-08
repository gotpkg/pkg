import { type Client, createClient } from "../api/generated/client";
import { CookieJar } from "../lib/cookie-jar";
import type { PageContext } from "../runtime/page-context";

/** The store API as the visitor whose request a page is handling. */
export interface RequestApi {
    /** The generated SDK's client. Every call carries the visitor's cookies as they now are. */
    readonly client: Client;
    /** The `Set-Cookie` values the API answered with, which the page's response passes on. */
    readonly setCookies: readonly string[];
}

// Headers of the visitor's request that the API reads: who signs in from what, in what language.
const FORWARDED_HEADERS = ["user-agent", "accept-language"];

/**
 * Calls the API in process through the runtime's fetcher, with the visitor's cookies, as the
 * visitor's browser would at the store's origin: no network hop and no token in the page.
 */
export function createRequestApi(page: PageContext, request: Request): RequestApi {
    const jar = new CookieJar(request.headers.get("cookie"));
    const setCookies: string[] = [];
    const client = createClient({
        baseUrl: new URL("/api", page.store.origin).href,
        fetch: async (input: RequestInfo | URL, init?: RequestInit) => {
            const apiRequest = new Request(input, init);
            for (const name of FORWARDED_HEADERS) {
                const value = request.headers.get(name);
                if (value !== null) {
                    apiRequest.headers.set(name, value);
                }
            }
            const cookie = jar.header();
            if (cookie === null) {
                apiRequest.headers.delete("cookie");
            } else {
                apiRequest.headers.set("cookie", cookie);
            }
            // Better Auth refuses a state-changing request whose Origin is not the store's.
            apiRequest.headers.set("origin", page.store.origin);
            const response = await page.fetchApi(apiRequest);
            for (const value of response.headers.getSetCookie()) {
                setCookies.push(value);
                jar.apply(value);
            }
            return response;
        },
    });
    return { client, setCookies };
}
