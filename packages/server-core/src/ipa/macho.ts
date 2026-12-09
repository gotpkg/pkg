import { ServerError } from "../errors";
import { joinBytes, StreamCursor } from "../streams/streams";

export interface CodeSignature {
    /** False when the executable has no LC_CODE_SIGNATURE: it was never signed. */
    readonly signed: boolean;
    /** The signed entitlements plist, or null when the signature carries none. */
    readonly entitlements: Uint8Array | null;
    /** LC_BUILD_VERSION platforms found: 2 is iOS, 7 the iOS simulator. */
    readonly platforms: readonly number[];
}

const arm64 = 0x0100000c;
const entitlementsSlot = 5;
export const iosSimulatorPlatform = 7;

function invalid(detail: string): ServerError {
    return new ServerError("ipa.metadata-invalid", `The app's executable ${detail}.`);
}

/**
 * Reads the main executable's code signature in one forward pass over its (inflating) stream:
 * header and load commands, then the signature SuperBlob's index, then the entitlements blob.
 * Universal binaries are read through their arm64 slice. Nothing past the blob is inflated.
 */
export async function readCodeSignature(
    stream: ReadableStream<Uint8Array>,
    maxBytes: number,
): Promise<CodeSignature> {
    const cursor = new StreamCursor(stream);
    try {
        const start = await sliceStart(cursor);
        return await readSlice(cursor, start, maxBytes);
    } finally {
        await cursor.cancel().catch(() => undefined);
    }
}

/** Where the arm64 (or only) Mach-O starts, and the bytes of it already read. */
async function sliceStart(cursor: StreamCursor): Promise<{ offset: number; read: Uint8Array }> {
    const first = await cursor.read(8);
    const header = view(first);
    const magic = header.getUint32(0);
    if (magic !== 0xcafebabe && magic !== 0xcafebabf) return { offset: 0, read: first };
    const count = header.getUint32(4);
    if (count === 0 || count > 16) throw invalid("is not a valid universal binary");
    const entryLength = magic === 0xcafebabf ? 32 : 20;
    const table = view(await cursor.read(count * entryLength));
    const slices = Array.from({ length: count }, (_, index) => {
        const at = index * entryLength;
        const offset =
            magic === 0xcafebabf ? Number(table.getBigUint64(at + 8)) : table.getUint32(at + 8);
        return { cpu: table.getUint32(at), offset };
    });
    const chosen = slices.find(slice => slice.cpu === arm64) ?? slices[0];
    if (!chosen || chosen.offset < cursor.position) throw invalid("has a malformed slice table");
    await cursor.skipTo(chosen.offset);
    return { offset: chosen.offset, read: new Uint8Array() };
}

async function readSlice(
    cursor: StreamCursor,
    start: { offset: number; read: Uint8Array },
    maxBytes: number,
): Promise<CodeSignature> {
    const rest = await cursor.read(28 - start.read.length);
    const header = view(joinBytes([start.read, rest], 28));
    const magic = header.getUint32(0, true);
    if (magic !== 0xfeedfacf && magic !== 0xfeedface) throw invalid("is not a Mach-O file");
    if (magic === 0xfeedfacf) await cursor.read(4);
    const commandsSize = header.getUint32(20, true);
    if (commandsSize > maxBytes) {
        throw new ServerError(
            "ipa.limits-exceeded",
            "The app's executable has too many load commands.",
        );
    }
    const commands = view(await cursor.read(commandsSize));
    const platforms: number[] = [];
    let signature: { offset: number; size: number } | null = null;
    for (let at = 0; at + 8 <= commands.byteLength;) {
        const command = commands.getUint32(at, true);
        const size = commands.getUint32(at + 4, true);
        if (size < 8 || at + size > commands.byteLength)
            throw invalid("has malformed load commands");
        if (command === 0x32 && size >= 12) platforms.push(commands.getUint32(at + 8, true));
        if (command === 0x1d && size >= 16) {
            signature = {
                offset: commands.getUint32(at + 8, true),
                size: commands.getUint32(at + 12, true),
            };
        }
        at += size;
    }
    if (!signature) return { signed: false, entitlements: null, platforms };
    const entitlements = await readEntitlements(cursor, start.offset + signature.offset, maxBytes);
    return { signed: true, entitlements, platforms };
}

async function readEntitlements(
    cursor: StreamCursor,
    superBlobStart: number,
    maxBytes: number,
): Promise<Uint8Array | null> {
    await cursor.skipTo(superBlobStart);
    const header = view(await cursor.read(12));
    if (header.getUint32(0) !== 0xfade0cc0) throw invalid("has a malformed code signature");
    const count = header.getUint32(8);
    if (count > 64) throw invalid("has a malformed code signature");
    const index = view(await cursor.read(count * 8));
    let blobOffset: number | null = null;
    for (let entry = 0; entry < count; entry++) {
        if (index.getUint32(entry * 8) === entitlementsSlot)
            blobOffset = index.getUint32(entry * 8 + 4);
    }
    if (blobOffset === null) return null;
    await cursor.skipTo(superBlobStart + blobOffset);
    const blob = view(await cursor.read(8));
    const length = blob.getUint32(4);
    if (blob.getUint32(0) !== 0xfade7171 || length < 8)
        throw invalid("has a malformed entitlements blob");
    if (length - 8 > maxBytes) {
        throw new ServerError(
            "ipa.limits-exceeded",
            "The app's entitlements are larger than the server reads.",
        );
    }
    return cursor.read(length - 8);
}

function view(bytes: Uint8Array): DataView {
    return new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
}
