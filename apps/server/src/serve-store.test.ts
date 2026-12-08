import { request as httpRequest } from "node:http";

import { parseStoreConfig } from "@gotpkg/store-core";
import { describe, expect, it } from "vitest";

import { serveStore } from "./serve-store";

const config = parseStoreConfig(
    {
        STORE_ORIGIN: "https://store.example",
        STORE_NAME: "Test Store",
        STORE_PKG_TEAM_ID: "ABCDE12345",
        STORE_AUTH_SECRET: "a-test-secret-that-is-long-enough-0123",
        STORE_ADMIN_EMAIL: "admin@example.com",
        STORE_RESEND_API_KEY: "re_test",
        STORE_EMAIL_FROM: "Store <store@example.com>",
        STORE_DATA_DIR: "/unused",
    },
    "node",
);

function gate() {
    const { promise, resolve } = Promise.withResolvers<void>();
    return { promise, open: resolve };
}

/** A runtime whose API holds /api/slow open until released, recording what happened when. */
function fakeRuntime() {
    const events: string[] = [];
    const release = gate();
    const received = gate();
    return {
        events,
        release,
        received,
        runtime: {
            async api(request: Request) {
                if (new URL(request.url).pathname !== "/api/slow")
                    return Response.json({ ok: true });
                received.open();
                await release.promise;
                events.push("publication acknowledged");
                return Response.json({ outcome: "published" });
            },
            async close() {
                events.push("runtime closed");
            },
        },
    };
}

/** One request on its own connection, so a closed listener refuses it. */
function get(url: URL): Promise<{ status: number; body: string }> {
    const { promise, resolve, reject } = Promise.withResolvers<{ status: number; body: string }>();
    const outgoing = httpRequest(url, { agent: false }, response => {
        const chunks: Buffer[] = [];
        response.on("data", (chunk: Buffer) => chunks.push(chunk));
        response.on("end", () =>
            resolve({ status: response.statusCode ?? 0, body: Buffer.concat(chunks).toString() }),
        );
    });
    outgoing.on("error", reject);
    outgoing.end();
    return promise;
}

describe("serveStore", () => {
    it("serves the API on the configured routes", async () => {
        const { runtime } = fakeRuntime();
        const server = await serveStore(runtime, {
            config,
            port: 0,
            hostname: "127.0.0.1",
            tasks: [],
        });

        expect(await get(new URL("/api/health", server.url))).toEqual({
            status: 200,
            body: '{"ok":true}',
        });
        await server.stop();
    });

    it("finishes requests in progress before closing the runtime, refusing new ones", async () => {
        const { runtime, events, release, received } = fakeRuntime();
        const server = await serveStore(runtime, {
            config,
            port: 0,
            hostname: "127.0.0.1",
            tasks: [],
        });
        const publication = get(new URL("/api/slow", server.url));
        await received.promise;

        const stopped = server.stop().then(() => events.push("stopped"));
        await expect(get(new URL("/api/health", server.url))).rejects.toThrow(/ECONNREFUSED/);
        release.open();

        expect(await publication).toEqual({ status: 200, body: '{"outcome":"published"}' });
        await stopped;
        expect(events).toEqual(["publication acknowledged", "runtime closed", "stopped"]);
    });

    it("lets a scheduled run finish before closing the runtime", async () => {
        const { runtime, events } = fakeRuntime();
        const running = gate();
        const started = gate();
        const server = await serveStore(runtime, {
            config,
            port: 0,
            hostname: "127.0.0.1",
            tasks: [
                {
                    name: "drain",
                    everyMs: 60_000,
                    run: async () => {
                        started.open();
                        await running.promise;
                        events.push("drain finished");
                    },
                },
            ],
        });
        await started.promise;

        const stopped = server.stop();
        running.open();
        await stopped;

        expect(events).toEqual(["drain finished", "runtime closed"]);
    });
});
