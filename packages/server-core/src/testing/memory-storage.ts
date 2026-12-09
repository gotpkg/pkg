import type { ArtifactStorage, ByteRange, CompletedPart } from "../ports";
import { collectBytes, joinBytes } from "../streams/streams";

interface Multipart {
    readonly key: string;
    readonly parts: Map<number, { tag: string; bytes: Uint8Array }>;
}

/**
 * Artifact storage in memory. Reads stream in chunks of `chunkSize` bytes, and every ranged
 * read is recorded, so tests can assert that the core streams and reads only what it needs.
 */
export class MemoryArtifactStorage implements ArtifactStorage {
    readonly objects = new Map<string, Uint8Array>();
    readonly reads: { key: string; range: ByteRange | null }[] = [];
    private readonly multiparts = new Map<string, Multipart>();
    private nextId = 1;

    constructor(private readonly chunkSize = 16 * 1024) {}

    async createMultipart(key: string): Promise<string> {
        const id = `multipart-${this.nextId++}`;
        this.multiparts.set(id, { key, parts: new Map() });
        return id;
    }

    async uploadPart(
        key: string,
        multipartId: string,
        partNumber: number,
        body: ReadableStream<Uint8Array>,
        length: number,
    ): Promise<string> {
        const multipart = this.multipartFor(key, multipartId);
        const bytes = await collectBytes(body, length);
        if (bytes.length !== length) throw new Error(`Part ${partNumber} is not ${length} bytes.`);
        const tag = `tag-${this.nextId++}`;
        multipart.parts.set(partNumber, { tag, bytes });
        return tag;
    }

    async completeMultipart(
        key: string,
        multipartId: string,
        parts: readonly CompletedPart[],
    ): Promise<void> {
        const multipart = this.multipartFor(key, multipartId);
        const chunks = parts.map(part => {
            const stored = multipart.parts.get(part.partNumber);
            if (!stored || stored.tag !== part.tag)
                throw new Error(`Part ${part.partNumber} is unknown.`);
            return stored.bytes;
        });
        this.objects.set(
            key,
            joinBytes(
                chunks,
                chunks.reduce((sum, chunk) => sum + chunk.length, 0),
            ),
        );
        this.multiparts.delete(multipartId);
    }

    async abortMultipart(_key: string, multipartId: string): Promise<void> {
        this.multiparts.delete(multipartId);
    }

    async put(key: string, bytes: Uint8Array): Promise<void> {
        this.objects.set(key, bytes.slice());
    }

    async head(key: string): Promise<{ size: number } | null> {
        const object = this.objects.get(key);
        return object ? { size: object.length } : null;
    }

    async get(key: string, range?: ByteRange): Promise<ReadableStream<Uint8Array> | null> {
        const object = this.objects.get(key);
        if (!object) return null;
        this.reads.push({ key, range: range ?? null });
        const start = range?.offset ?? 0;
        const end = range ? range.offset + range.length : object.length;
        let position = start;
        const chunkSize = this.chunkSize;
        return new ReadableStream({
            pull(controller) {
                if (position >= end) return controller.close();
                const next = Math.min(position + chunkSize, end);
                controller.enqueue(object.slice(position, next));
                position = next;
            },
        });
    }

    async delete(key: string): Promise<void> {
        this.objects.delete(key);
    }

    /** Multipart writes not yet completed or aborted. */
    get openMultipartCount(): number {
        return this.multiparts.size;
    }

    private multipartFor(key: string, multipartId: string): Multipart {
        const multipart = this.multiparts.get(multipartId);
        if (!multipart || multipart.key !== key)
            throw new Error(`No multipart ${multipartId} for ${key}.`);
        return multipart;
    }
}
