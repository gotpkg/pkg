import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterAll, describe, expect, it } from "vitest";

import { streamOf } from "../testing/bounded-streams";
import { describeArtifactStorage, heldStream } from "./artifact-storage-cases";
import { filesystemStorage } from "./filesystem";

const roots: string[] = [];

async function freshRoot(): Promise<string> {
    const root = await mkdtemp(join(tmpdir(), "server-artifacts-"));
    roots.push(root);
    return root;
}

afterAll(async () => {
    await Promise.all(roots.map(root => rm(root, { recursive: true, force: true })));
});

describeArtifactStorage("filesystem", async () => filesystemStorage(await freshRoot()));

describe("filesystem artifact storage", () => {
    it.each(["../escape", "a/../../b", "/absolute", "a//b", "", "a/./b", "a\\b"])(
        "refuses the key %j instead of reaching outside its directory",
        async key => {
            const storage = filesystemStorage(await freshRoot());

            await expect(storage.put(key, new Uint8Array(1))).rejects.toThrow(/key/);
            await expect(storage.get(key)).rejects.toThrow(/key/);
        },
    );

    it("leaves no staging files behind after completing or aborting", async () => {
        const root = await freshRoot();
        const storage = filesystemStorage(root);

        const done = await storage.createMultipart("a.ipa");
        const tag = await storage.uploadPart("a.ipa", done, 1, streamOf(new Uint8Array(4)), 4);
        await storage.completeMultipart("a.ipa", done, [{ partNumber: 1, tag }]);
        const dropped = await storage.createMultipart("b.ipa");
        await storage.uploadPart("b.ipa", dropped, 1, streamOf(new Uint8Array(4)), 4);
        await storage.abortMultipart("b.ipa", dropped);

        expect(await readdir(join(root, "multipart"))).toEqual([]);
        expect(await readdir(join(root, "tmp"))).toEqual([]);
    });

    it("never recreates an aborted multipart write's directory for a part still streaming", async () => {
        const root = await freshRoot();
        const storage = filesystemStorage(root);
        const id = await storage.createMultipart("a.ipa");
        const held = heldStream(new Uint8Array(1024));
        const writing = storage.uploadPart("a.ipa", id, 1, held.stream, 1024);
        await held.started;
        await storage.abortMultipart("a.ipa", id);
        held.release();

        await expect(writing).rejects.toThrow(/NoSuchUpload/);
        expect(await readdir(join(root, "multipart"))).toEqual([]);
        expect(await readdir(join(root, "tmp"))).toEqual([]);
    });

    it("refuses parts for a multipart write that belongs to another key", async () => {
        const storage = filesystemStorage(await freshRoot());
        const id = await storage.createMultipart("a.ipa");

        await expect(
            storage.uploadPart("b.ipa", id, 1, streamOf(new Uint8Array(1)), 1),
        ).rejects.toThrow(/NoSuchUpload/);
    });
});
