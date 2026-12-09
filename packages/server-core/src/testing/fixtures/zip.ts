import type { ByteRange } from "../../ports";
import { concat } from "./plist";

export interface FixtureEntry {
    readonly name: string;
    readonly data?: Uint8Array;
    /** `data` compressed with raw deflate; the entry is then stored deflated. */
    readonly deflated?: Uint8Array;
    /** Bytes the compressed data actually inflates to, when lying about them. */
    readonly declaredSize?: number;
    readonly encrypted?: boolean;
}

export interface ZipOptions {
    /** Write ZIP64 records and extra fields, as for archives past 4 GiB. */
    readonly zip64?: boolean;
    /** Claim this many entries in the end record. */
    readonly declaredEntryCount?: number;
    readonly comment?: string;
}

/** A ZIP archive built the way Xcode's exporter and `ditto` lay one out. */
export function buildZip(entries: readonly FixtureEntry[], options: ZipOptions = {}): Uint8Array {
    const locals: Uint8Array[] = [];
    const centrals: Uint8Array[] = [];
    let offset = 0;
    for (const entry of entries) {
        const data = entry.data ?? new Uint8Array();
        const deflate = entry.deflated !== undefined;
        const stored = entry.deflated ?? data;
        const name = new TextEncoder().encode(entry.name);
        const method = deflate ? 8 : 0;
        const flags = 0x0800 | (entry.encrypted ? 1 : 0);
        const size = entry.declaredSize ?? data.length;
        const extra = options.zip64 ? zip64Extra(size, stored.length, offset) : new Uint8Array();
        const field32 = (value: number) => (options.zip64 ? 0xffffffff : value);
        const local = header(30, view => {
            view.setUint32(0, 0x04034b50, true);
            view.setUint16(4, 45, true);
            view.setUint16(6, flags, true);
            view.setUint16(8, method, true);
            view.setUint32(18, field32(stored.length), true);
            view.setUint32(22, field32(size), true);
            view.setUint16(26, name.length, true);
            view.setUint16(28, extra.length, true);
        });
        const central = header(46, view => {
            view.setUint32(0, 0x02014b50, true);
            view.setUint16(4, 0x031e, true);
            view.setUint16(6, 45, true);
            view.setUint16(8, flags, true);
            view.setUint16(10, method, true);
            view.setUint32(20, field32(stored.length), true);
            view.setUint32(24, field32(size), true);
            view.setUint16(28, name.length, true);
            view.setUint16(30, extra.length, true);
            view.setUint32(42, field32(offset), true);
        });
        locals.push(local, name, extra, stored);
        centrals.push(central, name, extra);
        offset += local.length + name.length + extra.length + stored.length;
    }
    const directory = concat(centrals);
    const count = options.declaredEntryCount ?? entries.length;
    const comment = new TextEncoder().encode(options.comment ?? "");
    const tail = options.zip64
        ? [zip64End(count, directory.length, offset), zip64Locator(offset + directory.length)]
        : [];
    const end = header(22, view => {
        view.setUint32(0, 0x06054b50, true);
        view.setUint16(8, options.zip64 ? 0xffff : count, true);
        view.setUint16(10, options.zip64 ? 0xffff : count, true);
        view.setUint32(12, options.zip64 ? 0xffffffff : directory.length, true);
        view.setUint32(16, options.zip64 ? 0xffffffff : offset, true);
        view.setUint16(20, comment.length, true);
    });
    return concat([...locals, directory, ...tail, end, comment]);
}

function header(length: number, write: (view: DataView) => void): Uint8Array {
    const bytes = new Uint8Array(length);
    write(new DataView(bytes.buffer));
    return bytes;
}

function zip64Extra(size: number, compressed: number, offset: number): Uint8Array {
    return header(28, view => {
        view.setUint16(0, 0x0001, true);
        view.setUint16(2, 24, true);
        view.setBigUint64(4, BigInt(size), true);
        view.setBigUint64(12, BigInt(compressed), true);
        view.setBigUint64(20, BigInt(offset), true);
    });
}

function zip64End(count: number, size: number, offset: number): Uint8Array {
    return header(56, view => {
        view.setUint32(0, 0x06064b50, true);
        view.setBigUint64(4, 44n, true);
        view.setUint16(12, 45, true);
        view.setUint16(14, 45, true);
        view.setBigUint64(24, BigInt(count), true);
        view.setBigUint64(32, BigInt(count), true);
        view.setBigUint64(40, BigInt(size), true);
        view.setBigUint64(48, BigInt(offset), true);
    });
}

function zip64Locator(endOffset: number): Uint8Array {
    return header(20, view => {
        view.setUint32(0, 0x07064b50, true);
        view.setBigUint64(8, BigInt(endOffset), true);
        view.setUint32(16, 1, true);
    });
}

/** Ranged reads over bytes in memory, recording each range read. */
export function memorySource(bytes: Uint8Array) {
    const reads: ByteRange[] = [];
    return {
        size: bytes.length,
        reads,
        async read(range: ByteRange): Promise<ReadableStream<Uint8Array>> {
            reads.push(range);
            const slice = bytes.slice(range.offset, range.offset + range.length);
            let sent = 0;
            return new ReadableStream({
                pull(controller) {
                    if (sent >= slice.length) return controller.close();
                    controller.enqueue(slice.slice(sent, sent + 1024));
                    sent += 1024;
                },
            });
        },
    };
}
