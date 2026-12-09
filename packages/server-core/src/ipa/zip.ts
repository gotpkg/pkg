import { ServerError } from "../errors";
import type { ByteRange } from "../ports";
import { collectBytes } from "../streams/streams";

/** Ranged reads of an object in storage. */
export interface RangeSource {
    readonly size: number;
    read(range: ByteRange): Promise<ReadableStream<Uint8Array>>;
}

export interface ZipEntry {
    readonly name: string;
    readonly method: number;
    readonly compressedSize: number;
    readonly uncompressedSize: number;
    readonly localHeaderOffset: number;
}

export interface ZipLimits {
    readonly maxEntries: number;
    readonly maxCentralDirectoryBytes: number;
}

interface Directory {
    readonly entryCount: number;
    readonly size: number;
    readonly offset: number;
    /** Where the records after the central directory start. */
    readonly end: number;
}

const endRecordLength = 22;
const maxCommentLength = 0xffff;
const centralHeaderLength = 46;

export function invalid(detail: string): ServerError {
    return new ServerError("ipa.invalid-archive", detail);
}

/**
 * The archive's entries, read from its tail without touching file data. Every entry path must be
 * safe and no entry may be encrypted, whether or not the server will read it.
 */
export async function readCentralDirectory(
    source: RangeSource,
    limits: ZipLimits,
): Promise<ZipEntry[]> {
    const directory = await locateDirectory(source);
    if (directory.entryCount > limits.maxEntries) {
        throw new ServerError(
            "ipa.limits-exceeded",
            `The IPA has more than ${limits.maxEntries} entries.`,
        );
    }
    if (directory.size > limits.maxCentralDirectoryBytes) {
        throw new ServerError("ipa.limits-exceeded", "The IPA's ZIP directory is too large.");
    }
    if (directory.offset + directory.size > directory.end)
        throw invalid("The ZIP directory overlaps its end.");
    const bytes = await readRange(source, directory.offset, directory.size);
    const entries = parseEntries(bytes, directory.entryCount);
    const unsafe = entries.find(entry => !isSafeEntryPath(entry.name));
    if (unsafe)
        throw new ServerError(
            "ipa.unsafe-path",
            "The IPA contains a path that is not a plain relative path.",
        );
    return entries;
}

async function locateDirectory(source: RangeSource): Promise<Directory> {
    const tailLength = Math.min(source.size, endRecordLength + maxCommentLength);
    if (tailLength < endRecordLength) throw invalid("The file is too small to be a ZIP archive.");
    const tailStart = source.size - tailLength;
    const tail = await readRange(source, tailStart, tailLength);
    const view = viewOf(tail);
    for (let at = tail.length - endRecordLength; at >= 0; at--) {
        if (view.getUint32(at, true) !== 0x06054b50) continue;
        if (at + endRecordLength + view.getUint16(at + 20, true) > tail.length) continue;
        const end = tailStart + at;
        const directory = {
            entryCount: view.getUint16(at + 10, true),
            size: view.getUint32(at + 12, true),
            offset: view.getUint32(at + 16, true),
            end,
        };
        const usesZip64 =
            directory.entryCount === 0xffff ||
            directory.size === 0xffffffff ||
            directory.offset === 0xffffffff;
        return usesZip64 ? locateZip64Directory(source, tail, at, tailStart) : directory;
    }
    throw invalid("The file has no ZIP end record.");
}

async function locateZip64Directory(
    source: RangeSource,
    tail: Uint8Array,
    endAt: number,
    tailStart: number,
): Promise<Directory> {
    const locatorAt = endAt - 20;
    const tailView = viewOf(tail);
    if (locatorAt < 0 || tailView.getUint32(locatorAt, true) !== 0x07064b50) {
        throw invalid("The ZIP64 locator is missing.");
    }
    const recordOffset = Number(tailView.getBigUint64(locatorAt + 8, true));
    if (recordOffset + 56 > tailStart + locatorAt)
        throw invalid("The ZIP64 end record is out of range.");
    const record = viewOf(await readRange(source, recordOffset, 56));
    if (record.getUint32(0, true) !== 0x06064b50) throw invalid("The ZIP64 end record is missing.");
    return {
        entryCount: Number(record.getBigUint64(32, true)),
        size: Number(record.getBigUint64(40, true)),
        offset: Number(record.getBigUint64(48, true)),
        end: recordOffset,
    };
}

function parseEntries(bytes: Uint8Array, entryCount: number): ZipEntry[] {
    const view = viewOf(bytes);
    const decoder = new TextDecoder();
    const entries: ZipEntry[] = [];
    let at = 0;
    while (at < bytes.length) {
        if (at + centralHeaderLength > bytes.length || view.getUint32(at, true) !== 0x02014b50) {
            throw invalid("The ZIP directory is damaged.");
        }
        const nameLength = view.getUint16(at + 28, true);
        const extraLength = view.getUint16(at + 30, true);
        const next =
            at + centralHeaderLength + nameLength + extraLength + view.getUint16(at + 32, true);
        if (next > bytes.length) throw invalid("The ZIP directory is damaged.");
        if ((view.getUint16(at + 8, true) & 1) !== 0)
            throw invalid("The IPA contains encrypted entries.");
        const nameStart = at + centralHeaderLength;
        const sizes = applyZip64Extra(view, at, nameStart + nameLength, extraLength);
        entries.push({
            name: decoder.decode(bytes.subarray(nameStart, nameStart + nameLength)),
            method: view.getUint16(at + 10, true),
            ...sizes,
        });
        at = next;
    }
    if (entries.length !== entryCount) throw invalid("The ZIP directory's entry count is wrong.");
    return entries;
}

/** The sizes and offset, with any 0xFFFFFFFF placeholder replaced from the ZIP64 extra field. */
function applyZip64Extra(view: DataView, at: number, extraStart: number, extraLength: number) {
    let uncompressedSize = view.getUint32(at + 24, true);
    let compressedSize = view.getUint32(at + 20, true);
    let localHeaderOffset = view.getUint32(at + 42, true);
    for (let field = extraStart; field + 4 <= extraStart + extraLength;) {
        const id = view.getUint16(field, true);
        const length = view.getUint16(field + 2, true);
        if (id === 0x0001) {
            let value = field + 4;
            const take = () => {
                if (value + 8 > field + 4 + length)
                    throw invalid("The ZIP64 extra field is short.");
                const read = Number(view.getBigUint64(value, true));
                value += 8;
                return read;
            };
            if (uncompressedSize === 0xffffffff) uncompressedSize = take();
            if (compressedSize === 0xffffffff) compressedSize = take();
            if (localHeaderOffset === 0xffffffff) localHeaderOffset = take();
        }
        field += 4 + length;
    }
    return { uncompressedSize, compressedSize, localHeaderOffset };
}

/** A relative path of real segments: nothing absolute, no `.` or `..`, no backslashes or NUL. */
export function isSafeEntryPath(name: string): boolean {
    if (name === "" || name.startsWith("/") || hasControlOrBackslash(name)) return false;
    if (/^[A-Za-z]:/.test(name)) return false;
    const segments = (name.endsWith("/") ? name.slice(0, -1) : name).split("/");
    return segments.every(segment => segment !== "" && segment !== "." && segment !== "..");
}

function hasControlOrBackslash(name: string): boolean {
    for (let index = 0; index < name.length; index++) {
        const code = name.charCodeAt(index);
        if (code < 0x20 || code === 0x5c) return true;
    }
    return false;
}

export async function readRange(
    source: RangeSource,
    offset: number,
    length: number,
): Promise<Uint8Array> {
    if (length === 0) return new Uint8Array();
    if (offset < 0 || offset + length > source.size)
        throw invalid("A ZIP record lies outside the file.");
    const bytes = await collectBytes(await source.read({ offset, length }), length);
    if (bytes.length !== length) throw invalid("The archive ended early.");
    return bytes;
}

export function viewOf(bytes: Uint8Array): DataView {
    return new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
}
