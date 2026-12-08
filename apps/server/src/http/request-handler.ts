import type { ClientAddress, FetchHandler } from "@remix-run/node-fetch-server";

/** What the web app's Node page handler receives beside the request. */
export interface PageContext {
    /** Calls the API in process, as the visitor whose request is being rendered. */
    fetchApi(request: Request): Promise<Response>;
    store: { origin: string; name: string; pkgTeamId: string; pkgBundleId: string };
}

export type PageHandler = (request: Request, context: PageContext) => Promise<Response>;

export interface RequestHandlerOptions {
    /** The canonical origin every request is presented under, whatever Host the client sent. */
    origin: string;
    store: PageContext["store"];
    /** The API app, serving /api and /dl. */
    api: (request: Request) => Response | Promise<Response>;
    pages?: PageHandler;
    clientAddressHeader: string;
    resolveClientAddress: (peerAddress: string, headers: Headers) => string;
}

// Hop-by-hop claims about the original request. Only the harness speaks for the client, through
// `clientAddressHeader`.
const FORWARDING_HEADERS = [
    "forwarded",
    "x-forwarded-for",
    "x-forwarded-host",
    "x-forwarded-proto",
    "x-forwarded-port",
    "x-real-ip",
];

/**
 * The Node server's request handler: /api and /dl go to the API, every other path to the web
 * app's pages. Both see the configured origin and the client address the harness derived.
 */
export function createRequestHandler(options: RequestHandlerOptions): FetchHandler {
    const { origin, api, pages, clientAddressHeader } = options;

    return async (request: Request, client: ClientAddress) => {
        const address = options.resolveClientAddress(client.address, request.headers);
        const canonical = presentAs(request, origin, clientAddressHeader, address);
        if (isApiPath(new URL(canonical.url).pathname)) return api(canonical);
        if (pages === undefined) return new Response("Not found", { status: 404 });
        return pages(canonical, {
            fetchApi: async apiRequest =>
                api(presentAs(apiRequest, origin, clientAddressHeader, address)),
            store: options.store,
        });
    };
}

function isApiPath(pathname: string): boolean {
    return pathname === "/api" || pathname.startsWith("/api/") || pathname.startsWith("/dl/");
}

/** `request` at `origin`, with forwarding claims removed and the derived client address set. */
function presentAs(
    request: Request,
    origin: string,
    addressHeader: string,
    address: string,
): Request {
    const { pathname, search } = new URL(request.url);
    const url = new URL(`${pathname}${search}`, origin);
    const headers = new Headers(request.headers);
    for (const name of FORWARDING_HEADERS) headers.delete(name);
    headers.set(addressHeader, address);
    headers.set("host", url.host);
    return new Request(url, {
        method: request.method,
        headers,
        body: request.body,
        duplex: "half",
        signal: request.signal,
        redirect: "manual",
    });
}
