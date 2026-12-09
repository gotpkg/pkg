import { createHash } from "node:crypto";

import { describe, expect, it } from "vitest";

import { measuredSource, patternBytes, streamOf } from "../testing/bounded-streams";
import { nodeRandom, nodeSha256 } from "./node-ports";

const hex = (bytes: Uint8Array) => Buffer.from(bytes).toString("hex");
const expected = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");

describe("nodeSha256", () => {
    it("digests bytes in hand and streams alike", async () => {
        const bytes = patternBytes(0, 200_000);

        expect(hex(await nodeSha256.digest(bytes))).toBe(expected(bytes));
        expect(hex(await nodeSha256.digest(streamOf(bytes)))).toBe(expected(bytes));
    });

    it("digests incrementally", async () => {
        const digest = nodeSha256.incremental();
        await digest.update(patternBytes(0, 1000));
        await digest.update(patternBytes(1000, 1000));

        expect(hex(await digest.digest())).toBe(expected(patternBytes(0, 2000)));
    });

    it("never holds a whole stream", async () => {
        const source = measuredSource(32 * 1024 * 1024);
        await nodeSha256.digest(source.stream);

        expect(source.peak()).toBeLessThan(4 * 1024 * 1024);
    });
});

describe("nodeRandom", () => {
    it("returns fresh bytes of the requested length", () => {
        const first = nodeRandom.bytes(32);

        expect(first).toBeInstanceOf(Uint8Array);
        expect(first).toHaveLength(32);
        expect(hex(nodeRandom.bytes(32))).not.toBe(hex(first));
    });
});
