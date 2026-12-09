/** Reads a whole stream, refusing one longer than `maxBytes` without buffering past it. */
export async function collectBytes(
    stream: ReadableStream<Uint8Array>,
    maxBytes: number,
): Promise<Uint8Array<ArrayBuffer>> {
    const chunks: Uint8Array[] = [];
    let total = 0;
    const reader = stream.getReader();
    try {
        for (let result = await reader.read(); !result.done; result = await reader.read()) {
            total += result.value.length;
            if (total > maxBytes)
                throw new RangeError(`The stream is longer than ${maxBytes} bytes.`);
            chunks.push(result.value);
        }
    } catch (error) {
        await reader.cancel().catch(() => undefined);
        throw error;
    } finally {
        reader.releaseLock();
    }
    return joinBytes(chunks, total);
}

export function joinBytes(chunks: readonly Uint8Array[], total: number): Uint8Array<ArrayBuffer> {
    const joined = new Uint8Array(total);
    let offset = 0;
    for (const chunk of chunks) {
        joined.set(chunk, offset);
        offset += chunk.length;
    }
    return joined;
}

/** Sequential reads from a stream, holding at most one chunk beyond what was asked for. */
export class StreamCursor {
    position = 0;
    private readonly reader: ReadableStreamDefaultReader<Uint8Array>;
    private pending: Uint8Array = new Uint8Array();

    constructor(stream: ReadableStream<Uint8Array>) {
        this.reader = stream.getReader();
    }

    /** Exactly `length` bytes, or a RangeError at the end of the stream. */
    async read(length: number): Promise<Uint8Array> {
        const chunks: Uint8Array[] = [];
        let collected = 0;
        while (collected < length) {
            const chunk = await this.take(length - collected);
            chunks.push(chunk);
            collected += chunk.length;
        }
        return joinBytes(chunks, length);
    }

    /** Discards bytes up to `offset`. */
    async skipTo(offset: number): Promise<void> {
        if (offset < this.position) throw new RangeError("The stream cannot move backwards.");
        while (this.position < offset) await this.take(offset - this.position);
    }

    async cancel(): Promise<void> {
        await this.reader.cancel();
    }

    private async take(limit: number): Promise<Uint8Array> {
        if (this.pending.length === 0) {
            const result = await this.reader.read();
            if (result.done) throw new RangeError("The stream ended early.");
            this.pending = result.value;
        }
        const taken = this.pending.subarray(0, limit);
        this.pending = this.pending.subarray(taken.length);
        this.position += taken.length;
        return taken;
    }
}
