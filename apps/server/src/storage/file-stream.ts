import type { FileHandle } from "node:fs/promises";

const CHUNK_BYTES = 64 * 1024;

/**
 * Streams `length` bytes of an open file from `offset`, reading one chunk only when the consumer
 * asks for it, and closes the file when the stream ends, fails or is cancelled.
 */
export function fileRangeStream(
    file: FileHandle,
    offset: number,
    length: number,
): ReadableStream<Uint8Array> {
    let position = offset;
    const end = offset + length;

    return new ReadableStream<Uint8Array>({
        async pull(controller) {
            try {
                const size = Math.min(CHUNK_BYTES, end - position);
                if (size === 0) {
                    await file.close();
                    controller.close();
                    return;
                }
                const chunk = new Uint8Array(size);
                const { bytesRead } = await file.read(chunk, 0, size, position);
                if (bytesRead === 0) throw new Error("The stored object is shorter than recorded.");
                position += bytesRead;
                controller.enqueue(chunk.subarray(0, bytesRead));
            } catch (error) {
                await file.close();
                controller.error(error);
            }
        },
        cancel: () => file.close(),
    });
}

/** Writes `body` to `file`, awaiting each chunk's write before reading the next. */
export async function writeStream(
    file: FileHandle,
    body: ReadableStream<Uint8Array>,
    maxBytes: number,
): Promise<number> {
    let written = 0;
    for await (const chunk of body) {
        written += chunk.byteLength;
        if (written > maxBytes) throw new Error("The body is longer than its declared length.");
        await file.write(chunk);
    }
    return written;
}
