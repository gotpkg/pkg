import { createHash } from "node:crypto";

/**
 * Bytes held by live ArrayBuffers right now, after a full collection, so garbage chunks do not
 * count. Needs Node's --expose-gc (vitest.config.ts passes it).
 */
export function liveArrayBufferBytes(): number {
    if (globalThis.gc === undefined) throw new Error("Run the tests with --expose-gc.");
    globalThis.gc();
    return process.memoryUsage().arrayBuffers;
}

const PATTERN_PERIOD = 251;

/** Deterministic content: byte i of a stream is `i % 251`, so any slice can be recomputed. */
export function patternBytes(offset: number, length: number): Uint8Array {
    const bytes = new Uint8Array(length);
    const period = Math.min(PATTERN_PERIOD, length);
    for (let index = 0; index < period; index++) bytes[index] = (offset + index) % PATTERN_PERIOD;
    // Every filled prefix is a whole number of periods, so copying it continues the pattern.
    for (let filled = period; filled < length; filled *= 2) {
        bytes.copyWithin(filled, 0, Math.min(filled, length - filled));
    }
    return bytes;
}

export function sha256Hex(bytes: Uint8Array): string {
    return createHash("sha256").update(bytes).digest("hex");
}

/**
 * Produces `total` pattern bytes in fresh chunks only when pulled, sampling live memory every
 * `sampleEvery` chunks. `peak()` is the most memory ever held above the level at creation.
 */
export function measuredSource(total: number, chunkSize = 64 * 1024, sampleEvery = 32) {
    const baseline = liveArrayBufferBytes();
    let produced = 0;
    let pulls = 0;
    let peak = 0;
    const stream = new ReadableStream<Uint8Array>(
        {
            pull(controller) {
                if (produced >= total) {
                    controller.close();
                    return;
                }
                if (pulls++ % sampleEvery === 0) {
                    peak = Math.max(peak, liveArrayBufferBytes() - baseline);
                }
                const size = Math.min(chunkSize, total - produced);
                controller.enqueue(patternBytes(produced, size));
                produced += size;
            },
        },
        { highWaterMark: 0 },
    );
    return { stream, peak: () => peak };
}

/**
 * Opens a stream and reads it to its end without keeping it, sampling live memory every
 * `sampleEvery` chunks. Returns the byte count, the SHA-256 of what was read, and the peak memory
 * held above the level before opening, so a body buffered while opening counts too.
 */
export async function measuredDrain(
    open: () => Promise<ReadableStream<Uint8Array> | null>,
    sampleEvery = 32,
) {
    const baseline = liveArrayBufferBytes();
    const stream = await open();
    if (stream === null) throw new Error("Nothing to read.");
    const hash = createHash("sha256");
    let bytes = 0;
    let chunks = 0;
    let peak = 0;
    for await (const chunk of stream) {
        hash.update(chunk);
        bytes += chunk.byteLength;
        if (chunks++ % sampleEvery === 0) peak = Math.max(peak, liveArrayBufferBytes() - baseline);
    }
    return { bytes, sha256: hash.digest("hex"), peak };
}

export async function readAll(stream: ReadableStream<Uint8Array>): Promise<Uint8Array> {
    return new Uint8Array(await new Response(stream).arrayBuffer());
}

export function streamOf(bytes: Uint8Array): ReadableStream<Uint8Array> {
    return new Response(bytes).body as ReadableStream<Uint8Array>;
}
