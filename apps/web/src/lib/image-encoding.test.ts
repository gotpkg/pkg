import { describe, expect, test } from "vitest";

import { encodeWithinLimit, MAX_IMAGE_BYTES } from "./image-encoding";

function blobOfSize(size: number): Blob {
    return new Blob([new Uint8Array(size)], { type: "image/jpeg" });
}

describe("encodeWithinLimit", () => {
    test("keeps the first encoding that fits", async () => {
        const qualities: number[] = [];
        const blob = await encodeWithinLimit(async quality => {
            qualities.push(quality);
            return blobOfSize(1000);
        });

        expect(blob.size).toBe(1000);
        expect(qualities).toEqual([0.9]);
    });

    test("lowers the quality until the photo fits in 2 MB", async () => {
        const qualities: number[] = [];
        const blob = await encodeWithinLimit(async quality => {
            qualities.push(quality);
            return blobOfSize(quality > 0.6 ? MAX_IMAGE_BYTES + 1 : MAX_IMAGE_BYTES);
        });

        expect(blob.size).toBe(MAX_IMAGE_BYTES);
        expect(qualities.at(-1)).toBeLessThanOrEqual(0.6);
        expect(qualities).toEqual([...qualities].sort((a, b) => b - a));
    });

    test("fails rather than upload a photo the server would refuse", async () => {
        await expect(
            encodeWithinLimit(async () => blobOfSize(MAX_IMAGE_BYTES + 1)),
        ).rejects.toThrow(/2 MB/);
    });
});
