import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";

import { type TestContext, testContext } from "../../test/context";
import { seedMember } from "../../test/members";
import { asPublisher, bodyOf, boxie, sha256Hex, stageIpa } from "../../test/publishing";
import type { ServerContext } from "../context";
import { uploadParts } from "../db/catalog";
import type { ArtifactStorage } from "../ports";
import { publishUpload } from "../publication/publish";
import { fixturePng, pngChunk, pngHeader, pngSignature } from "../testing/fixtures/images";
import { buildFixtureIpa } from "../testing/fixtures/ipa";
import { concat } from "../testing/fixtures/plist";
import { putUploadArtwork } from "./artwork";
import { assembleUpload } from "./assemble";
import { putUploadPart } from "./parts";
import { findUpload } from "./records";
import { createUpload, deleteUpload, getUpload } from "./uploads";

const bytes = Uint8Array.from({ length: 2500 }, (_, index) => index % 251);
const part = (number: number) => bytes.slice((number - 1) * 1000, number * 1000);

async function staging() {
    const context = await testContext({ uploadPartBytes: 1000, ipaMaxBytes: 10_000 });
    const publisher = asPublisher(await seedMember(context, "admin@example.com", "administrator"));
    const { upload } = await createUpload(context, publisher, {
        size: bytes.length,
        sha256: sha256Hex(bytes),
        idempotencyKey: "k1",
    });
    const send = (number: number, content = part(number), sha256 = sha256Hex(content)) =>
        putUploadPart(context, publisher, upload.id, number, {
            body: bodyOf(content, 100),
            length: content.length,
            sha256,
        });
    return { context, publisher, upload, send };
}

describe("createUpload", () => {
    it("reports part size, count and limits before any bytes", async () => {
        const { context, upload } = await staging();
        expect(upload).toMatchObject({
            size: 2500,
            partSize: 1000,
            partCount: 3,
            maxSize: 10_000,
            expiresAt: new Date(context.clock.now().getTime() + 24 * 3600 * 1000),
            receivedParts: [],
            artwork: false,
            state: "staged",
            artifactId: null,
        });
    });

    it("returns the same upload for a repeated key and refuses the key for other content", async () => {
        const { context, publisher, upload } = await staging();
        const again = await createUpload(context, publisher, {
            size: 2500,
            sha256: sha256Hex(bytes),
            idempotencyKey: "k1",
        });
        expect(again).toEqual({ upload, created: false });
        await expect(
            createUpload(context, publisher, {
                size: 2501,
                sha256: sha256Hex(bytes),
                idempotencyKey: "k1",
            }),
        ).rejects.toMatchObject({ code: "upload.idempotency-conflict" });
    });

    it("refuses IPAs over the size limit and malformed digests", async () => {
        const { context, publisher } = await staging();
        await expect(
            createUpload(context, publisher, {
                size: 10_001,
                sha256: "0".repeat(64),
                idempotencyKey: "big",
            }),
        ).rejects.toMatchObject({
            code: "upload.too-large",
        });
        await expect(
            createUpload(context, publisher, { size: 1, sha256: "XYZ", idempotencyKey: "bad" }),
        ).rejects.toMatchObject({
            code: "upload.invalid",
        });
    });

    it("is for publishers only", async () => {
        const { context } = await staging();
        const member = asPublisher(await seedMember(context, "member@example.com"));
        await expect(
            createUpload(context, member, { size: 1, sha256: "0".repeat(64), idempotencyKey: "m" }),
        ).rejects.toMatchObject({
            code: "auth.forbidden",
        });
    });
});

describe("putUploadPart", () => {
    it("streams parts to storage and lists them as received", async () => {
        const { context, publisher, upload, send } = await staging();
        expect(await send(3)).toEqual({ partNumber: 3, size: 500, sha256: sha256Hex(part(3)) });
        await send(1);
        expect((await getUpload(context, publisher, upload.id)).receivedParts).toEqual([1, 3]);
    });

    it("accepts identical retries without rewriting storage and refuses different content", async () => {
        const { context, upload, send } = await staging();
        await send(1);
        const writes: number[] = [];
        const storage = context.storage as ArtifactStorage;
        const original = storage.uploadPart.bind(storage);
        storage.uploadPart = async (...args) => {
            writes.push(args[2]);
            return original(...args);
        };
        await expect(send(1)).resolves.toMatchObject({ partNumber: 1 });
        expect(writes).toEqual([]);
        await expect(send(1, part(2))).rejects.toMatchObject({ code: "upload.part-conflict" });
        expect(upload.id).toBeTruthy();
    });

    it("refuses wrong lengths, bodies that miss their digest, and unknown part numbers", async () => {
        const { context, publisher, upload, send } = await staging();
        await expect(send(1, part(1).slice(0, 999))).rejects.toMatchObject({
            code: "upload.part-length-mismatch",
        });
        await expect(send(1, part(1), sha256Hex(part(2)))).rejects.toMatchObject({
            code: "upload.part-digest-mismatch",
        });
        await expect(send(4, part(3))).rejects.toMatchObject({ code: "upload.part-out-of-range" });
        expect((await getUpload(context, publisher, upload.id)).receivedParts).toEqual([]);
    });

    it("refuses parts for expired and deleted uploads", async () => {
        const { context, publisher, upload, send } = await staging();
        context.clock.advance(24 * 3600 * 1000);
        await expect(send(1)).rejects.toMatchObject({ code: "upload.expired" });
        expect((await getUpload(context, publisher, upload.id)).state).toBe("expired");
        const fresh = await staging();
        await deleteUpload(fresh.context, fresh.publisher, fresh.upload.id);
        expect(fresh.context.storage.openMultipartCount).toBe(0);
        await expect(fresh.send(1)).rejects.toMatchObject({ code: "upload.closed" });
        expect((await getUpload(fresh.context, fresh.publisher, fresh.upload.id)).state).toBe(
            "aborted",
        );
    });
});

describe("deleteUpload", () => {
    it("retries deleting the bytes when storage failed the first time", async () => {
        const { context, publisher, upload, send } = await staging();
        await send(1);
        await send(2);
        await send(3);
        await assembleUpload(context, await findUpload(context, upload.id));
        const remove = context.storage.delete.bind(context.storage);
        const deletions: string[] = [];
        context.storage.delete = async key => {
            deletions.push(key);
            if (deletions.length === 1) throw new Error("storage is down");
            return remove(key);
        };
        await expect(deleteUpload(context, publisher, upload.id)).rejects.toThrow(
            "storage is down",
        );
        expect((await getUpload(context, publisher, upload.id)).state).toBe("aborted");
        await deleteUpload(context, publisher, upload.id);
        expect(context.storage.objects.size).toBe(0);
        await deleteUpload(context, publisher, upload.id);
        expect(deletions).toHaveLength(2);
    });
});

/**
 * The context as one request sees it while another works: its next read returns, and only then
 * does `between` run, before the request's own next statement.
 */
function interleavedAfterNextRead(
    context: TestContext,
    between: () => Promise<unknown>,
): ServerContext {
    let armed = true;
    const db = new Proxy(context.persistence.db, {
        get(target, property, receiver) {
            const value: unknown = Reflect.get(target, property, receiver);
            if (property !== "select" || !armed || typeof value !== "function") return value;
            armed = false;
            return (...args: unknown[]) => delayedResult(value.apply(target, args), between);
        },
    });
    return { ...context, persistence: { db, atomic: units => context.persistence.atomic(units) } };
}

/** A query builder whose result arrives only after `between` finished. */
function delayedResult<T>(builder: T, between: () => Promise<unknown>): T {
    if (builder === null || typeof builder !== "object") return builder;
    return new Proxy(builder, {
        get(target, property, receiver) {
            const value: unknown = Reflect.get(target, property, receiver);
            if (typeof value !== "function") return value;
            if (property === "then") {
                return (resolve: (rows: unknown) => void, reject: (error: unknown) => void) =>
                    (value as (onRows: (rows: unknown) => unknown) => Promise<unknown>)
                        .call(target, async (rows: unknown) => {
                            await between();
                            return rows;
                        })
                        .then(resolve, reject);
            }
            return (...args: unknown[]) => delayedResult(value.apply(target, args), between);
        },
    });
}

describe("deleteUpload against a publication", () => {
    it("refuses and keeps the bytes when the publication commits between its read and write", async () => {
        const context = await testContext({ uploadPartBytes: 4096 });
        const publisher = asPublisher(
            await seedMember(context, "admin@example.com", "administrator"),
        );
        const uploadId = await stageIpa(context, publisher, buildFixtureIpa(boxie));
        const raced = interleavedAfterNextRead(context, () =>
            publishUpload(context, publisher, uploadId, {
                notes: "",
                expectedCurrentArtifactId: null,
                allowCompatibilityChanges: false,
            }),
        );
        await expect(deleteUpload(raced, publisher, uploadId)).rejects.toMatchObject({
            code: "upload.closed",
        });
        expect((await getUpload(context, publisher, uploadId)).state).toBe("published");
        expect(context.storage.objects.has(`artifacts/${uploadId}.ipa`)).toBe(true);
    });
});

describe("putUploadArtwork", () => {
    it("keeps a sanitized PNG and refuses other formats", async () => {
        const { context, publisher, upload } = await staging();
        const png = fixturePng();
        await putUploadArtwork(context, publisher, upload.id, {
            length: png.length,
            body: bodyOf(png),
        });
        expect((await getUpload(context, publisher, upload.id)).artwork).toBe(true);
        const gif = new TextEncoder().encode("GIF89a.....");
        await expect(
            putUploadArtwork(context, publisher, upload.id, {
                length: gif.length,
                body: bodyOf(gif),
            }),
        ).rejects.toMatchObject({ code: "image.unsupported-type" });
    });

    it("accepts a 1024-pixel app icon even when none of its pixels compress", async () => {
        const { context, publisher, upload } = await staging();
        // 1024 rows of a filter byte and 1024 RGBA pixels, in zlib's stored deflate blocks.
        const scanlines = 1024 * (1 + 1024 * 4);
        const zlib = 2 + Math.ceil(scanlines / 65_535) * 5 + scanlines + 4;
        const png = concat([
            pngSignature,
            pngHeader(1024, 1024),
            pngChunk("IDAT", new Uint8Array(zlib)),
            pngChunk("IEND"),
        ]);
        await putUploadArtwork(context, publisher, upload.id, {
            length: png.length,
            body: bodyOf(png, 64 * 1024),
        });
        expect((await getUpload(context, publisher, upload.id)).artwork).toBe(true);
    });
});

/** Holds the first storage part write at a gate until released; counts every write. */
function gateFirstStoragePartWrite(storage: ArtifactStorage) {
    const original = storage.uploadPart.bind(storage);
    let release: () => void = () => undefined;
    const gate = new Promise<void>(resolve => (release = resolve));
    let entered: () => void = () => undefined;
    const firstWrite = new Promise<void>(resolve => (entered = resolve));
    const writes: number[] = [];
    storage.uploadPart = async (key, multipartId, partNumber, body, length) => {
        writes.push(partNumber);
        if (writes.length === 1) {
            entered();
            await gate;
        }
        return original(key, multipartId, partNumber, body, length);
    };
    return { writes, firstWrite, release: () => release() };
}

describe("concurrent part uploads", () => {
    it("lets one request write a part while another for it is told to retry", async () => {
        const { context, publisher, upload, send } = await staging();
        const gated = gateFirstStoragePartWrite(context.storage);
        const first = send(1);
        await gated.firstWrite;
        await expect(send(1)).rejects.toMatchObject({
            code: "upload.part-in-progress",
            status: 409,
            headers: { "Retry-After": "5" },
        });
        expect((await getUpload(context, publisher, upload.id)).receivedParts).toEqual([]);
        gated.release();
        await expect(first).resolves.toMatchObject({ partNumber: 1 });
        await expect(send(1)).resolves.toMatchObject({ partNumber: 1 });
        await send(2);
        await send(3);
        expect(gated.writes).toEqual([1, 2, 3]);
        await assembleUpload(context, await findUpload(context, upload.id));
        expect(context.storage.objects.get(`artifacts/${upload.id}.ipa`)).toEqual(bytes);
    });

    it("withdraws the claim of a request that fails, so the part can be sent again", async () => {
        const { context, publisher, upload, send } = await staging();
        const original = context.storage.uploadPart.bind(context.storage);
        context.storage.uploadPart = async () => {
            throw new Error("storage is unavailable");
        };
        await expect(send(1)).rejects.toThrow("storage is unavailable");
        context.storage.uploadPart = original;
        await expect(send(1, part(1), sha256Hex(part(2)))).rejects.toMatchObject({
            code: "upload.part-digest-mismatch",
        });
        await expect(send(1)).resolves.toMatchObject({ partNumber: 1 });
        expect((await getUpload(context, publisher, upload.id)).receivedParts).toEqual([1]);
    });

    it("takes over a claim left by a request that stopped without finishing", async () => {
        const { context, upload, send } = await staging();
        const now = context.clock.now();
        const claimedAt = (minutesAgo: number) => new Date(now.getTime() - minutesAgo * 60_000);
        await context.persistence.db.insert(uploadParts).values({
            uploadId: upload.id,
            partNumber: 1,
            size: 1000,
            sha256: sha256Hex(part(1)),
            tag: "",
            receivedAt: claimedAt(14),
        });
        await expect(send(1)).rejects.toMatchObject({ code: "upload.part-in-progress" });
        await context.persistence.db
            .update(uploadParts)
            .set({ receivedAt: claimedAt(15) })
            .where(eq(uploadParts.uploadId, upload.id));
        await expect(send(1)).resolves.toMatchObject({ partNumber: 1 });
        const [row] = await context.persistence.db.select().from(uploadParts);
        expect(row?.tag).not.toBe("");
    });

    it("makes a part sent again when a stalled request finishes after a takeover", async () => {
        const { context, publisher, upload, send } = await staging();
        const gated = gateFirstStoragePartWrite(context.storage);
        const stalled = send(1);
        await gated.firstWrite;
        context.clock.advance(15 * 60_000);
        await expect(send(1)).resolves.toMatchObject({ partNumber: 1 });
        gated.release();
        // Its storage write may have replaced the takeover's, so neither is trusted.
        await expect(stalled).rejects.toMatchObject({ code: "upload.part-in-progress" });
        expect((await getUpload(context, publisher, upload.id)).receivedParts).toEqual([]);
        await send(1);
        await send(2);
        await send(3);
        await assembleUpload(context, await findUpload(context, upload.id));
        expect(context.storage.objects.get(`artifacts/${upload.id}.ipa`)).toEqual(bytes);
    });
});
