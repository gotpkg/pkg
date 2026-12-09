import { concat } from "./plist";

export interface FixtureExecutableOptions {
    /** XML entitlements to sign in; null signs without an entitlements blob. */
    readonly entitlements: Uint8Array | null;
    /** LC_BUILD_VERSION platform: 2 iOS, 7 iOS simulator. */
    readonly platform?: number;
    /** False leaves out LC_CODE_SIGNATURE, as an unsigned build has none. */
    readonly signed?: boolean;
    /** A universal binary with an x86_64 slice before the arm64 one. */
    readonly fat?: boolean;
    /** Bytes of stand-in code before the signature. */
    readonly codeBytes?: number;
}

const arm64 = 0x0100000c;
const x86_64 = 0x01000007;

/** A minimal 64-bit Mach-O executable with a code signature SuperBlob at its end. */
export function fixtureExecutable(options: FixtureExecutableOptions): Uint8Array {
    const slice = thinExecutable(options, arm64);
    if (!options.fat) return slice;
    const other = thinExecutable({ ...options, platform: 7 }, x86_64);
    const align = 4096;
    const firstOffset = align;
    const secondOffset = firstOffset + Math.ceil(other.length / align) * align;
    const header = new Uint8Array(8 + 2 * 20);
    const view = new DataView(header.buffer);
    view.setUint32(0, 0xcafebabe);
    view.setUint32(4, 2);
    [
        [x86_64, firstOffset, other.length],
        [arm64, secondOffset, slice.length],
    ].forEach(([cpu, offset, size], index) => {
        const at = 8 + index * 20;
        view.setUint32(at, cpu ?? 0);
        view.setUint32(at + 8, offset ?? 0);
        view.setUint32(at + 12, size ?? 0);
        view.setUint32(at + 16, 12);
    });
    const fat = new Uint8Array(secondOffset + slice.length);
    fat.set(header, 0);
    fat.set(other, firstOffset);
    fat.set(slice, secondOffset);
    return fat;
}

function thinExecutable(options: FixtureExecutableOptions, cpuType: number): Uint8Array {
    const signed = options.signed ?? true;
    const commandsSize = 24 + (signed ? 16 : 0);
    const code = new Uint8Array(options.codeBytes ?? 256).fill(0x90);
    const signatureOffset = 32 + commandsSize + code.length;
    const signature = signed ? superBlob(options.entitlements) : new Uint8Array();
    const head = new Uint8Array(32 + commandsSize);
    const view = new DataView(head.buffer);
    view.setUint32(0, 0xfeedfacf, true);
    view.setUint32(4, cpuType, true);
    view.setUint32(12, 2, true);
    view.setUint32(16, signed ? 2 : 1, true);
    view.setUint32(20, commandsSize, true);
    view.setUint32(32, 0x32, true);
    view.setUint32(36, 24, true);
    view.setUint32(40, options.platform ?? 2, true);
    view.setUint32(44, 0x00110000, true);
    if (signed) {
        view.setUint32(56, 0x1d, true);
        view.setUint32(60, 16, true);
        view.setUint32(64, signatureOffset, true);
        view.setUint32(68, signature.length, true);
    }
    return concat([head, code, signature]);
}

function blob(magic: number, payload: Uint8Array): Uint8Array {
    const header = new Uint8Array(8);
    const view = new DataView(header.buffer);
    view.setUint32(0, magic);
    view.setUint32(4, 8 + payload.length);
    return concat([header, payload]);
}

function superBlob(entitlements: Uint8Array | null): Uint8Array {
    const blobs: [number, Uint8Array][] = [[0, blob(0xfade0c02, new Uint8Array(64))]];
    if (entitlements) blobs.push([5, blob(0xfade7171, entitlements)]);
    const indexLength = 12 + blobs.length * 8;
    const index = new Uint8Array(indexLength);
    const view = new DataView(index.buffer);
    let offset = indexLength;
    blobs.forEach(([slot, content], position) => {
        view.setUint32(12 + position * 8, slot);
        view.setUint32(16 + position * 8, offset);
        offset += content.length;
    });
    view.setUint32(0, 0xfade0cc0);
    view.setUint32(4, offset);
    view.setUint32(8, blobs.length);
    return concat([index, ...blobs.map(([, content]) => content)]);
}
