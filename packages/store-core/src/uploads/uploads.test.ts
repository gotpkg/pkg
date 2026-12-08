import { describe, expect, it } from "vitest";

import { testContext } from "../../test/context";
import { seedMember } from "../../test/members";
import { asPublisher, bodyOf, sha256Hex } from "../../test/publishing";
import type { ArtifactStorage } from "../ports";
import { fixturePng } from "../testing/fixtures/images";
import { putUploadArtwork } from "./artwork";
import { putUploadPart } from "./parts";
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
});
