import { ServerError } from "../errors";
import { collectBytes } from "../streams/streams";
import { invalid, type RangeSource, readRange, viewOf, type ZipEntry } from "./zip";

const localHeaderLength = 30;

/** The entry's contents, inflated, refusing anything past `maxBytes`. */
export async function readEntry(
    source: RangeSource,
    entry: ZipEntry,
    maxBytes: number,
): Promise<Uint8Array> {
    const stream = await openEntry(source, entry, maxBytes);
    try {
        return await collectBytes(stream, maxBytes);
    } catch (error) {
        throw asArchiveError(error, entry);
    }
}

/** Inflation failures arrive as the runtime's own errors; they mean a damaged entry. */
export function asArchiveError(error: unknown, entry: ZipEntry): ServerError {
    if (error instanceof ServerError) return error;
    return new ServerError("ipa.invalid-archive", `${entry.name} could not be read.`, {
        cause: error,
    });
}

/** Streams the entry's contents, inflating as it goes, and fails past its declared size. */
export async function openEntry(
    source: RangeSource,
    entry: ZipEntry,
    maxBytes: number,
): Promise<ReadableStream<Uint8Array>> {
    if (entry.uncompressedSize > maxBytes) {
        throw new ServerError(
            "ipa.limits-exceeded",
            `${entry.name} is larger than the server reads.`,
        );
    }
    if (entry.method !== 0 && entry.method !== 8)
        throw invalid(`${entry.name} uses an unsupported compression method.`);
    const header = viewOf(await readRange(source, entry.localHeaderOffset, localHeaderLength));
    if (header.getUint32(0, true) !== 0x04034b50) throw invalid("A ZIP local header is damaged.");
    const dataOffset =
        entry.localHeaderOffset +
        localHeaderLength +
        header.getUint16(26, true) +
        header.getUint16(28, true);
    if (dataOffset + entry.compressedSize > source.size)
        throw invalid("A ZIP entry runs past the archive.");
    if (entry.method === 0 && entry.compressedSize !== entry.uncompressedSize) {
        throw invalid("A stored ZIP entry has inconsistent sizes.");
    }
    const raw =
        entry.compressedSize === 0
            ? new ReadableStream<Uint8Array>({ start: controller => controller.close() })
            : await source.read({ offset: dataOffset, length: entry.compressedSize });
    const inflated =
        entry.method === 8
            ? raw.pipeThrough(
                  new DecompressionStream("deflate-raw") as unknown as TransformStream<
                      Uint8Array,
                      Uint8Array
                  >,
              )
            : raw;
    return inflated.pipeThrough(exactLength(entry));
}

/** Fails a stream that differs from the entry's declared size, so a ZIP bomb stops early. */
function exactLength(entry: ZipEntry): TransformStream<Uint8Array, Uint8Array> {
    let total = 0;
    return new TransformStream({
        transform(chunk, controller) {
            total += chunk.length;
            if (total > entry.uncompressedSize) {
                controller.error(
                    new ServerError(
                        "ipa.limits-exceeded",
                        `${entry.name} inflates past its declared size.`,
                    ),
                );
                return;
            }
            controller.enqueue(chunk);
        },
        flush(controller) {
            if (total !== entry.uncompressedSize)
                controller.error(invalid(`${entry.name} is shorter than declared.`));
        },
    });
}
