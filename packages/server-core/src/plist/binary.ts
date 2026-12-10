import { maxPlistDepth, PlistError, type PlistValue } from "./value";

const appleEpochMs = Date.UTC(2001, 0, 1);
const trailerLength = 32;

interface Trailer {
    readonly offsetSize: number;
    readonly referenceSize: number;
    readonly objectCount: number;
    readonly topObject: number;
    readonly offsetTableOffset: number;
}

/** Reads Apple's `bplist00` format, refusing cycles, dangling references and deep nesting. */
export function parseBinaryPlist(bytes: Uint8Array): PlistValue {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const trailer = readTrailer(bytes, view);
    const reader = new BinaryReader(bytes, view, trailer);
    return reader.object(trailer.topObject, 0, new Set());
}

function readTrailer(bytes: Uint8Array, view: DataView): Trailer {
    if (bytes.length < 8 + trailerLength) throw new PlistError("The binary plist is truncated.");
    const start = bytes.length - trailerLength;
    const trailer = {
        offsetSize: view.getUint8(start + 6),
        referenceSize: view.getUint8(start + 7),
        objectCount: Number(view.getBigUint64(start + 8)),
        topObject: Number(view.getBigUint64(start + 16)),
        offsetTableOffset: Number(view.getBigUint64(start + 24)),
    };
    const tableEnd = trailer.offsetTableOffset + trailer.objectCount * trailer.offsetSize;
    const valid =
        trailer.offsetSize >= 1 &&
        trailer.offsetSize <= 8 &&
        trailer.referenceSize >= 1 &&
        trailer.referenceSize <= 8 &&
        trailer.objectCount >= 1 &&
        trailer.objectCount <= bytes.length &&
        trailer.topObject < trailer.objectCount &&
        trailer.offsetTableOffset >= 8 &&
        tableEnd <= start;
    if (!valid) throw new PlistError("The binary plist's trailer is invalid.");
    return trailer;
}

/**
 * Reads objects by reference. Objects may be shared, so a small plist could refer to its objects
 * exponentially often: visits are capped at the plist's length, more than any plist Apple writes
 * needs, and scalars are decoded once however often they are referred to.
 */
class BinaryReader {
    private visits = 0;
    private readonly scalars = new Map<number, PlistValue>();

    constructor(
        private readonly bytes: Uint8Array,
        private readonly view: DataView,
        private readonly trailer: Trailer,
    ) {}

    object(index: number, depth: number, ancestors: Set<number>): PlistValue {
        if (index >= this.trailer.objectCount) throw new PlistError("Dangling object reference.");
        if (depth > maxPlistDepth || ancestors.has(index)) {
            throw new PlistError("The binary plist is cyclic or nested too deeply.");
        }
        if (++this.visits > this.bytes.length) {
            throw new PlistError("The binary plist refers to its objects too often.");
        }
        const offset = this.unsigned(
            this.trailer.offsetTableOffset + index * this.trailer.offsetSize,
            this.trailer.offsetSize,
        );
        if (offset < 8 || offset >= this.trailer.offsetTableOffset) {
            throw new PlistError("Object offset out of range.");
        }
        const marker = this.byte(offset);
        const kind = marker >> 4;
        if (kind === 0xa || kind === 0xc || kind === 0xd) {
            return this.container(offset, marker, depth, new Set(ancestors).add(index));
        }
        const known = this.scalars.get(index);
        if (known !== undefined) return known;
        const scalar = this.scalar(offset, marker);
        this.scalars.set(index, scalar);
        return scalar;
    }

    private scalar(offset: number, marker: number): PlistValue {
        const low = marker & 0x0f;
        switch (marker >> 4) {
            case 0x0:
                if (marker === 0x08 || marker === 0x09) return marker === 0x09;
                break;
            case 0x1:
                return this.integer(offset + 1, 1 << low);
            case 0x2:
                if (low === 2) return this.view.getFloat32(this.within(offset + 1, 4));
                if (low === 3) return this.view.getFloat64(this.within(offset + 1, 8));
                break;
            case 0x3:
                if (marker === 0x33) {
                    const seconds = this.view.getFloat64(this.within(offset + 1, 8));
                    return new Date(appleEpochMs + seconds * 1000);
                }
                break;
            case 0x4: {
                const { start, length } = this.lengthOf(offset, low);
                return this.bytes.slice(this.within(start, length), start + length);
            }
            case 0x5: {
                const { start, length } = this.lengthOf(offset, low);
                return new TextDecoder().decode(
                    this.bytes.subarray(this.within(start, length), start + length),
                );
            }
            case 0x6: {
                const { start, length } = this.lengthOf(offset, low);
                this.within(start, length * 2);
                let text = "";
                for (let unit = 0; unit < length; unit++) {
                    text += String.fromCharCode(this.view.getUint16(start + unit * 2));
                }
                return text;
            }
            case 0x8:
                return this.unsigned(offset + 1, low + 1);
        }
        throw new PlistError(`Unsupported binary plist object 0x${marker.toString(16)}.`);
    }

    private container(
        offset: number,
        marker: number,
        depth: number,
        ancestors: Set<number>,
    ): PlistValue {
        const { start, length } = this.lengthOf(offset, marker & 0x0f);
        const size = this.trailer.referenceSize;
        const isDict = marker >> 4 === 0xd;
        this.within(start, length * size * (isDict ? 2 : 1));
        const reference = (position: number) => this.unsigned(start + position * size, size);
        if (!isDict) {
            return Array.from({ length }, (_, item) =>
                this.object(reference(item), depth + 1, ancestors),
            );
        }
        const dict = new Map<string, PlistValue>();
        for (let entry = 0; entry < length; entry++) {
            const key = this.object(reference(entry), depth + 1, ancestors);
            if (typeof key !== "string") throw new PlistError("A dictionary key is not a string.");
            dict.set(key, this.object(reference(length + entry), depth + 1, ancestors));
        }
        return dict;
    }

    /** A length in the marker's low nibble, or in the integer object after it. */
    private lengthOf(offset: number, low: number): { start: number; length: number } {
        if (low !== 0x0f) return { start: offset + 1, length: low };
        const intMarker = this.byte(offset + 1);
        if (intMarker >> 4 !== 0x1) throw new PlistError("Invalid length.");
        const width = 1 << (intMarker & 0x0f);
        const length = this.integer(offset + 2, width);
        if (length < 0 || length > this.bytes.length) throw new PlistError("Invalid length.");
        return { start: offset + 2 + width, length };
    }

    private integer(offset: number, width: number): number {
        this.within(offset, width);
        if (width === 8) return Number(this.view.getBigInt64(offset));
        if (width === 16) return Number(this.view.getBigUint64(offset + 8));
        if (width > 8) throw new PlistError("Invalid integer width.");
        return this.unsigned(offset, width);
    }

    private unsigned(offset: number, width: number): number {
        this.within(offset, width);
        let value = 0;
        for (let index = 0; index < width; index++)
            value = value * 256 + (this.bytes[offset + index] ?? 0);
        return value;
    }

    private byte(offset: number): number {
        return this.bytes[this.within(offset, 1)] ?? 0;
    }

    /** Returns `offset` after checking `length` bytes from it lie inside the plist. */
    private within(offset: number, length: number): number {
        if (offset < 0 || length < 0 || offset + length > this.bytes.length) {
            throw new PlistError("The binary plist is truncated.");
        }
        return offset;
    }
}
