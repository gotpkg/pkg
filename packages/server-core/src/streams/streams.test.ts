import { describe, expect, it } from "vitest";

import { collectBytes, StreamCursor } from "./streams";

function chunked(bytes: Uint8Array, size: number): ReadableStream<Uint8Array> {
    let offset = 0;
    return new ReadableStream({
        pull(controller) {
            if (offset >= bytes.length) return controller.close();
            controller.enqueue(bytes.slice(offset, offset + size));
            offset += size;
        },
    });
}

const bytes = Uint8Array.from({ length: 100 }, (_, index) => index);

describe("collectBytes", () => {
    it("joins chunks and refuses streams longer than the bound", async () => {
        expect(await collectBytes(chunked(bytes, 7), 100)).toEqual(bytes);
        await expect(collectBytes(chunked(bytes, 7), 99)).rejects.toThrow(RangeError);
    });
});

describe("StreamCursor", () => {
    it("reads exact lengths across chunk boundaries and skips forward", async () => {
        const cursor = new StreamCursor(chunked(bytes, 7));
        expect(await cursor.read(3)).toEqual(Uint8Array.of(0, 1, 2));
        await cursor.skipTo(50);
        expect(cursor.position).toBe(50);
        expect(await cursor.read(10)).toEqual(bytes.slice(50, 60));
        await expect(cursor.read(41)).rejects.toThrow(RangeError);
    });

    it("refuses to move backwards", async () => {
        const cursor = new StreamCursor(chunked(bytes, 7));
        await cursor.read(10);
        await expect(cursor.skipTo(5)).rejects.toThrow(RangeError);
    });
});
