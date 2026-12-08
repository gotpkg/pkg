import { createIsomorphicFn, getGlobalStartContext } from "@tanstack/react-start";
import { getRequest } from "@tanstack/react-start/server";

import { type Client, createClient } from "./generated/client";

/**
 * The store API client for one router. The generated query keys include the base URL, so the
 * server render and the browser use the same one, `<origin>/api`. In the browser it is plain
 * same-origin HTTP with the session cookie. During the server render it calls the API in process
 * through the runtime's fetcher, carrying the visitor's cookie: no network hop, no CORS, and no
 * token in client JavaScript.
 */
export const createApiClient = createIsomorphicFn()
    .server((): Client => {
        const context = getGlobalStartContext();
        if (context === undefined) {
            throw new Error("A page rendered without its runtime's page context");
        }
        const cookie = getRequest().headers.get("cookie");
        return createClient({
            baseUrl: new URL("/api", context.store.origin).href,
            fetch: (input: RequestInfo | URL, init?: RequestInit) => {
                const request = new Request(input, init);
                if (cookie !== null) {
                    request.headers.set("cookie", cookie);
                }
                return context.fetchApi(request);
            },
        });
    })
    .client((): Client => createClient({ baseUrl: new URL("/api", location.origin).href }));
