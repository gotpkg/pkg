// Downloads stream from R2 on Workers: the IPA reaches the installer in several chunks, and nothing
// on the way reads a stored object whole. The bucket is wrapped so any buffering read throws.
import { buildZip, fixtureIpaEntries } from "@gotpkg/server-core/testing";
import { env } from "cloudflare:workers";
import { afterEach, expect, it } from "vitest";

import type { ContractHarness } from "../contract/harness";

import { CONTRACT_LIMITS, PKG_SERVER_VARIABLES } from "../contract/harness";
import { APP_TEAM, publication, uploadAll } from "../contract/publishing";
import { json, TestServer } from "../contract/server";
import { workersFactory } from "../contract/workers-harness";

const BUFFERING = new Set(["arrayBuffer", "text", "json", "blob", "bytes"]);

/** The bucket, with every object read refusing to buffer and every streamed body recorded. */
function nonBufferingBucket(bucket: R2Bucket, streamed: ReadableStream[]): R2Bucket {
    return new Proxy(bucket, {
        get(target, key) {
            if (key === "get") {
                return async (...args: Parameters<R2Bucket["get"]>) => {
                    const object = await target.get(...args);
                    if (object === null) {
                        return null;
                    }
                    return new Proxy(object, {
                        get(inner, property) {
                            if (typeof property === "string" && BUFFERING.has(property)) {
                                throw new Error(`An R2 object was read whole with ${property}()`);
                            }
                            const value: unknown = Reflect.get(inner, property, inner);
                            if (property === "body" && value instanceof ReadableStream) {
                                streamed.push(value);
                            }
                            return typeof value === "function" ? value.bind(inner) : value;
                        },
                    });
                };
            }
            const value: unknown = Reflect.get(target, key, target);
            return typeof value === "function" ? value.bind(target) : value;
        },
    });
}

let harness: ContractHarness | undefined;
afterEach(async () => {
    await harness?.dispose();
});

it("streams a multi-part IPA to the installer without buffering it", async () => {
    const streamed: ReadableStream[] = [];
    harness = await workersFactory(nonBufferingBucket(env.R2, streamed))({
        variables: PKG_SERVER_VARIABLES,
        limits: CONTRACT_LIMITS,
        now: new Date(),
        updateRateLimit: { windowMs: 60_000, max: 1000 },
        appleConfigured: false,
    });
    const server = new TestServer(harness);
    const admin = await server.bootstrapAdministrator();
    const size = 2 * harness.context.config.limits.uploadPartBytes + 1024;
    const options = {
        teamId: APP_TEAM,
        bundleId: "com.example.large",
        name: "Large",
        version: "1.0",
        build: "1",
    };
    const bytes = buildZip([
        ...fixtureIpaEntries(options),
        {
            name: "Payload/Large.app/payload.bin",
            data: Uint8Array.from({ length: size }, (_, index) => (index * 31 + 7) & 0xff),
        },
    ]);
    const upload = await uploadAll(admin.browser, bytes);
    expect(upload.partCount).toBe(3);
    const published = await publication(admin.browser, upload.id);
    expect(published.status).toBe(200);
    const { artifact } = await json<{ artifact: { id: string } }>(published);

    const grant = await json<{ manifestUrl: string }>(
        await admin.browser.post(`/api/artifacts/${artifact.id}/installation-grants`),
    );
    const ipaPath = new URL(grant.manifestUrl).pathname.replace(/manifest\.plist$/, "app.ipa");
    const before = streamed.length;
    const response = await server.anonymous().get(ipaPath);
    expect(response.status).toBe(200);
    expect(streamed.length).toBeGreaterThan(before);

    const reader = response.body?.getReader();
    expect(reader).toBeDefined();
    let chunks = 0;
    let received = 0;
    let largest = 0;
    for (
        let read = await reader?.read();
        read !== undefined && !read.done;
        read = await reader?.read()
    ) {
        chunks += 1;
        received += read.value.length;
        largest = Math.max(largest, read.value.length);
    }
    expect(received).toBe(bytes.length);
    expect(chunks).toBeGreaterThan(1);
    expect(largest).toBeLessThan(bytes.length);

    const range = await server.anonymous().get(ipaPath, { Range: `bytes=${size}-${size + 99}` });
    expect(range.status).toBe(206);
    expect(new Uint8Array(await range.arrayBuffer())).toEqual(bytes.subarray(size, size + 100));
});
