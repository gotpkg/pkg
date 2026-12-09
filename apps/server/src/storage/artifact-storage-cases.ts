import { randomUUID } from "node:crypto";

import type { ArtifactStorage } from "@gotpkg/server-core";
import { beforeEach, describe, expect, it } from "vitest";

import {
    measuredDrain,
    measuredSource,
    patternBytes,
    readAll,
    sha256Hex,
    streamOf,
} from "../testing/bounded-streams";

const MiB = 1024 * 1024;
// S3 and R2 refuse multipart parts below 5 MiB except the last, so every backend uses this size.
const PART = 5 * MiB;
const LARGE = 32 * MiB;
// Far below LARGE: whatever a backend keeps in flight, it must not be the whole object.
const MEMORY_BOUND = 12 * MiB;

const text = (value: string) => new TextEncoder().encode(value);

/** ArtifactStorage's contract (server-core's ports.ts), run against each Node backend. */
export function describeArtifactStorage(name: string, create: () => Promise<ArtifactStorage>) {
    describe(`${name} artifact storage`, () => {
        let storage: ArtifactStorage;
        let key: string;

        beforeEach(async () => {
            storage = await create();
            key = `artifacts/${randomUUID()}.ipa`;
        });

        it("stores a small object whole and reads it back, or reports it absent", async () => {
            expect(await storage.head(key)).toBeNull();
            expect(await storage.get(key)).toBeNull();

            await storage.put(key, text("hello, server"));

            expect(await storage.head(key)).toEqual({ size: 13 });
            const body = await storage.get(key);
            expect(new TextDecoder().decode(await readAll(body!))).toBe("hello, server");
        });

        it("streams only the requested range", async () => {
            await storage.put(key, patternBytes(0, 1000));

            const middle = await readAll((await storage.get(key, { offset: 100, length: 50 }))!);
            const last = await readAll((await storage.get(key, { offset: 999, length: 1 }))!);

            expect(middle).toEqual(patternBytes(100, 50));
            expect(last).toEqual(patternBytes(999, 1));
        });

        it("deletes, succeeding when nothing is there", async () => {
            await storage.put(key, text("x"));
            await storage.delete(key);
            await storage.delete(key);

            expect(await storage.head(key)).toBeNull();
        });

        it("assembles parts in part-number order, invisible until complete", async () => {
            const id = await storage.createMultipart(key);
            const second = await storage.uploadPart(
                key,
                id,
                2,
                streamOf(patternBytes(PART, 10)),
                10,
            );
            const first = await storage.uploadPart(
                key,
                id,
                1,
                streamOf(patternBytes(0, PART)),
                PART,
            );

            expect(await storage.head(key)).toBeNull();
            await storage.completeMultipart(key, id, [
                { partNumber: 2, tag: second },
                { partNumber: 1, tag: first },
            ]);

            expect(await storage.head(key)).toEqual({ size: PART + 10 });
            const tail = await readAll((await storage.get(key, { offset: PART - 5, length: 15 }))!);
            expect(tail).toEqual(patternBytes(PART - 5, 15));
        });

        it("replaces a part uploaded again under the same number", async () => {
            const id = await storage.createMultipart(key);
            await storage.uploadPart(key, id, 1, streamOf(text("first try")), 9);
            const retried = await storage.uploadPart(key, id, 1, streamOf(text("retried!!")), 9);
            await storage.completeMultipart(key, id, [{ partNumber: 1, tag: retried }]);

            expect(new TextDecoder().decode(await readAll((await storage.get(key))!))).toBe(
                "retried!!",
            );
        });

        it.each([
            ["fewer", "short", 6],
            ["more", "too long", 6],
        ])("refuses a part carrying %s bytes than promised", async (_, content, length) => {
            const id = await storage.createMultipart(key);

            await expect(
                storage.uploadPart(key, id, 1, streamOf(text(content)), length),
            ).rejects.toThrow(/length/);
            const retried = await storage.uploadPart(key, id, 1, streamOf(text("sixsix")), 6);
            await storage.completeMultipart(key, id, [{ partNumber: 1, tag: retried }]);
            expect(await storage.head(key)).toEqual({ size: 6 });
        });

        it("refuses a part whose stream fails midway, and accepts the retry", async () => {
            const id = await storage.createMultipart(key);
            let sent = false;
            const failing = new ReadableStream<Uint8Array>({
                pull(controller) {
                    if (sent) controller.error(new Error("connection reset"));
                    else controller.enqueue(text("half"));
                    sent = true;
                },
            });

            await expect(storage.uploadPart(key, id, 1, failing, 8)).rejects.toThrow(
                /connection reset/,
            );
            const retried = await storage.uploadPart(key, id, 1, streamOf(text("complete")), 8);
            await storage.completeMultipart(key, id, [{ partNumber: 1, tag: retried }]);
            expect(await storage.head(key)).toEqual({ size: 8 });
        });

        it("refuses to complete with a tag a later upload replaced", async () => {
            const id = await storage.createMultipart(key);
            const stale = await storage.uploadPart(key, id, 1, streamOf(text("old")), 3);
            await storage.uploadPart(key, id, 1, streamOf(text("new")), 3);

            await expect(
                storage.completeMultipart(key, id, [{ partNumber: 1, tag: stale }]),
            ).rejects.toThrow(/InvalidPart/);
            expect(await storage.head(key)).toBeNull();
        });

        it("aborts an unfinished multipart write, also when it is already gone", async () => {
            const id = await storage.createMultipart(key);
            const tag = await storage.uploadPart(key, id, 1, streamOf(text("abc")), 3);
            await storage.abortMultipart(key, id);
            await storage.abortMultipart(key, id);

            await expect(
                storage.completeMultipart(key, id, [{ partNumber: 1, tag }]),
            ).rejects.toThrow(/NoSuchUpload/);
            expect(await storage.head(key)).toBeNull();
        });

        it("fails a part still streaming when its multipart write is aborted", async () => {
            const id = await storage.createMultipart(key);
            const held = heldStream(patternBytes(0, PART));
            const writing = storage.uploadPart(key, id, 1, held.stream, PART);
            await held.started;
            await storage.abortMultipart(key, id);
            held.release();

            await expect(writing).rejects.toThrow(/NoSuchUpload/);
            await expect(
                storage.uploadPart(key, id, 1, streamOf(text("again")), 5),
            ).rejects.toThrow(/NoSuchUpload/);
            expect(await storage.head(key)).toBeNull();
        });

        it("streams a large part in and the object out without holding either whole", async () => {
            const id = await storage.createMultipart(key);
            const source = measuredSource(LARGE);
            const tag = await storage.uploadPart(key, id, 1, source.stream, LARGE);
            await storage.completeMultipart(key, id, [{ partNumber: 1, tag }]);
            expect(source.peak()).toBeLessThan(MEMORY_BOUND);

            const download = await measuredDrain(() => storage.get(key));
            expect(download.bytes).toBe(LARGE);
            expect(download.sha256).toBe(sha256Hex(patternBytes(0, LARGE)));
            expect(download.peak).toBeLessThan(MEMORY_BOUND);
        }, 30_000);
    });
}

/**
 * A stream that sends its first chunk at once and the rest only after `release()`, so a test
 * can act while a backend is in the middle of reading it. `started` settles on the first read.
 */
export function heldStream(bytes: Uint8Array) {
    const { promise: started, resolve: begin } = Promise.withResolvers<void>();
    const { promise: released, resolve: release } = Promise.withResolvers<void>();
    const firstChunk = Math.min(64 * 1024, bytes.length - 1);
    let sent = false;
    const stream = new ReadableStream<Uint8Array>({
        async pull(controller) {
            if (!sent) {
                sent = true;
                controller.enqueue(bytes.slice(0, firstChunk));
                begin();
                return;
            }
            await released;
            controller.enqueue(bytes.slice(firstChunk));
            controller.close();
        },
    });
    return { stream, started, release: () => release() };
}
