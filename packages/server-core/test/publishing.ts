import { createHash } from "node:crypto";

import type { ActiveMember } from "../src/context";
import {
    publishUpload,
    type PublicationInput,
    type PublicationReceipt,
} from "../src/publication/publish";
import type { Publisher } from "../src/publishing/publisher";
import { buildFixtureIpa, type FixtureIpaOptions } from "../src/testing/fixtures/ipa";
import { putUploadPart } from "../src/uploads/parts";
import { createUpload } from "../src/uploads/uploads";
import type { TestContext } from "./context";

export const sha256Hex = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");

/** A stream that hands out `bytes` in small chunks, as a request body would. */
export function bodyOf(bytes: Uint8Array, chunkSize = 1000): ReadableStream<Uint8Array> {
    let offset = 0;
    return new ReadableStream({
        pull(controller) {
            if (offset >= bytes.length) return controller.close();
            controller.enqueue(bytes.slice(offset, offset + chunkSize));
            offset += chunkSize;
        },
    });
}

export const asPublisher = (member: ActiveMember): Publisher => ({ kind: "member", member });

export const boxie: FixtureIpaOptions = {
    teamId: "ABCDE12345",
    bundleId: "com.example.boxie",
    name: "Boxie",
    version: "1.0",
    build: "100",
    profileExpiresAt: new Date("2027-12-01T00:00:00Z"),
};

let keys = 0;

/** Creates an upload for `bytes` and sends every part. */
export async function stageIpa(
    context: TestContext,
    publisher: Publisher,
    bytes: Uint8Array,
): Promise<string> {
    const { upload } = await createUpload(context, publisher, {
        size: bytes.length,
        sha256: sha256Hex(bytes),
        idempotencyKey: `key-${++keys}`,
    });
    for (let part = 1; part <= upload.partCount; part++) {
        const start = (part - 1) * upload.partSize;
        const slice = bytes.slice(start, start + upload.partSize);
        await putUploadPart(context, publisher, upload.id, part, {
            body: bodyOf(slice),
            length: slice.length,
            sha256: sha256Hex(slice),
        });
    }
    return upload.id;
}

/** Stages and publishes a fixture IPA. */
export async function publishFixture(
    context: TestContext,
    publisher: Publisher,
    options: Partial<FixtureIpaOptions> = {},
    input: Partial<PublicationInput> = {},
): Promise<PublicationReceipt> {
    const uploadId = await stageIpa(context, publisher, buildFixtureIpa({ ...boxie, ...options }));
    return publishUpload(context, publisher, uploadId, {
        notes: "",
        expectedCurrentArtifactId: null,
        allowCompatibilityChanges: false,
        ...input,
    });
}
