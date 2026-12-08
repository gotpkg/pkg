import { describe, expect, it } from "vitest";

import { createClientAddressResolver } from "./client-address";
import { createRequestHandler, type PageHandler } from "./request-handler";

const ORIGIN = "https://store.example";
const ADDRESS_HEADER = "x-store-client-address";
const store = {
    origin: ORIGIN,
    name: "Store",
    pkgTeamId: "ABCDE12345",
    pkgBundleId: "dev.gotpkg.store",
};

function recorder() {
    const seen: Request[] = [];
    const handle = async (request: Request) => {
        seen.push(request);
        return new Response(`api ${new URL(request.url).pathname}`);
    };
    return { seen, handle };
}

function handlerWith(options: { pages?: PageHandler; trustedProxies?: string[] } = {}) {
    const api = recorder();
    const handler = createRequestHandler({
        origin: ORIGIN,
        store,
        api: api.handle,
        pages: options.pages,
        clientAddressHeader: ADDRESS_HEADER,
        resolveClientAddress: createClientAddressResolver(options.trustedProxies ?? []),
    });
    const send = (request: Request, peer = "203.0.113.9") =>
        handler(request, { address: peer, family: "IPv4", port: 50000 });
    return { api, send };
}

describe("createRequestHandler", () => {
    it.each(["/api", "/api/store", "/api/auth/sign-in", "/dl/token/app.ipa"])(
        "sends %s to the API",
        async path => {
            const { api, send } = handlerWith();
            const response = await send(new Request(`http://127.0.0.1:3000${path}?x=1`));

            expect(await response.text()).toBe(`api ${path}`);
            expect(api.seen[0]?.url).toBe(`${ORIGIN}${path}?x=1`);
        },
    );

    it("presents the configured origin whatever the client claims", async () => {
        const { api, send } = handlerWith();
        await send(
            new Request("http://evil.example/api/store", {
                headers: {
                    host: "evil.example",
                    "x-forwarded-host": "evil.example",
                    "x-forwarded-proto": "http",
                    forwarded: "host=evil.example;proto=http",
                },
            }),
        );

        const seen = api.seen[0];
        expect(seen?.url).toBe(`${ORIGIN}/api/store`);
        expect(seen?.headers.get("host")).toBe("store.example");
        for (const name of ["x-forwarded-host", "x-forwarded-proto", "forwarded"]) {
            expect(seen?.headers.get(name)).toBeNull();
        }
    });

    it("replaces any client-supplied address with the one it derived", async () => {
        const { api, send } = handlerWith();
        await send(
            new Request(`${ORIGIN}/api/store`, {
                headers: {
                    [ADDRESS_HEADER]: "198.51.100.1",
                    "x-forwarded-for": "198.51.100.2",
                    "x-real-ip": "198.51.100.3",
                },
            }),
        );

        expect(api.seen[0]?.headers.get(ADDRESS_HEADER)).toBe("203.0.113.9");
        expect(api.seen[0]?.headers.get("x-forwarded-for")).toBeNull();
        expect(api.seen[0]?.headers.get("x-real-ip")).toBeNull();
    });

    it("uses the forwarded client only behind a trusted proxy", async () => {
        const { api, send } = handlerWith({ trustedProxies: ["172.16.0.0/12"] });
        const forwarded = () =>
            new Request(`${ORIGIN}/api/store`, { headers: { "x-forwarded-for": "198.51.100.2" } });

        await send(forwarded(), "172.18.0.2");
        await send(forwarded(), "203.0.113.9");

        expect(api.seen.map(request => request.headers.get(ADDRESS_HEADER))).toEqual([
            "198.51.100.2",
            "203.0.113.9",
        ]);
    });

    it("streams a request body through", async () => {
        const { api, send } = handlerWith();
        await send(new Request(`${ORIGIN}/api/uploads`, { method: "PUT", body: "part bytes" }));

        expect(api.seen[0]?.method).toBe("PUT");
        expect(await api.seen[0]?.text()).toBe("part bytes");
    });

    it("hands every other path to the pages with an in-process API fetcher", async () => {
        const pages: PageHandler = async (request, context) => {
            const apiResponse = await context.fetchApi(
                new Request(`${context.store.origin}/api/me`, {
                    headers: { cookie: "session=1", [ADDRESS_HEADER]: "198.51.100.66" },
                }),
            );
            return new Response(
                `page ${new URL(request.url).pathname} + ${await apiResponse.text()}`,
            );
        };
        const { api, send } = handlerWith({ pages });

        const response = await send(new Request("http://127.0.0.1:3000/apps/1"));

        expect(await response.text()).toBe("page /apps/1 + api /api/me");
        expect(api.seen[0]?.headers.get("cookie")).toBe("session=1");
        expect(api.seen[0]?.headers.get(ADDRESS_HEADER)).toBe("203.0.113.9");
    });

    it("answers 404 for pages while no web app is mounted", async () => {
        const { api, send } = handlerWith();
        const response = await send(new Request(`${ORIGIN}/apps`));

        expect(response.status).toBe(404);
        expect(api.seen).toHaveLength(0);
    });

    it("does not treat look-alike prefixes as the API", async () => {
        const { api, send } = handlerWith();
        await send(new Request(`${ORIGIN}/apis`));
        await send(new Request(`${ORIGIN}/dl`));

        expect(api.seen).toHaveLength(0);
    });
});
