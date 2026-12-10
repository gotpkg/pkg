// Plist encoders for building fixtures; the server itself only parses.
import { base64 } from "../../encoding";

export type FixtureValue =
    | string
    | number
    | boolean
    | Date
    | Uint8Array
    | FixtureValue[]
    | { [key: string]: FixtureValue };

const appleEpoch = Date.UTC(2001, 0, 1);

export function xmlPlist(value: FixtureValue): Uint8Array {
    const body = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
${xmlValue(value)}
</plist>
`;
    return new TextEncoder().encode(body);
}

function escapeXml(text: string): string {
    return text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
}

function xmlValue(value: FixtureValue): string {
    if (typeof value === "string") return `<string>${escapeXml(value)}</string>`;
    if (typeof value === "boolean") return value ? "<true/>" : "<false/>";
    if (typeof value === "number") {
        return Number.isInteger(value) ? `<integer>${value}</integer>` : `<real>${value}</real>`;
    }
    if (value instanceof Date)
        return `<date>${value.toISOString().replace(/\.\d{3}Z$/, "Z")}</date>`;
    if (value instanceof Uint8Array) return `<data>\n${base64(value)}\n</data>`;
    if (Array.isArray(value)) return `<array>\n${value.map(xmlValue).join("\n")}\n</array>`;
    const entries = Object.entries(value).map(
        ([key, entry]) => `\t<key>${escapeXml(key)}</key>\n${xmlValue(entry)}`,
    );
    return `<dict>\n${entries.join("\n")}\n</dict>`;
}

/** bplist00 with 2-byte object references and 4-byte offsets. */
export function binaryPlist(value: FixtureValue): Uint8Array {
    const objects: Uint8Array[] = [];
    const add = (encode: (refs: number[]) => Uint8Array, children: FixtureValue[]): number => {
        const index = objects.length;
        objects.push(new Uint8Array());
        const refs = children.map(child => addValue(child));
        objects[index] = encode(refs);
        return index;
    };
    const addValue = (item: FixtureValue): number => {
        if (Array.isArray(item)) return add(refs => container(0xa0, refs.length, refs), item);
        if (typeof item === "object" && !(item instanceof Date) && !(item instanceof Uint8Array)) {
            const keys = Object.keys(item);
            return add(
                refs => container(0xd0, keys.length, refs),
                [...keys, ...keys.map(key => item[key] as FixtureValue)],
            );
        }
        objects.push(scalar(item));
        return objects.length - 1;
    };
    const top = addValue(value);
    const header = new TextEncoder().encode("bplist00");
    const offsets: number[] = [];
    let position = header.length;
    for (const object of objects) {
        offsets.push(position);
        position += object.length;
    }
    const offsetTable = new Uint8Array(offsets.length * 4);
    const offsetView = new DataView(offsetTable.buffer);
    offsets.forEach((offset, index) => offsetView.setUint32(index * 4, offset));
    const trailer = new Uint8Array(32);
    const trailerView = new DataView(trailer.buffer);
    trailer[6] = 4;
    trailer[7] = 2;
    trailerView.setBigUint64(8, BigInt(objects.length));
    trailerView.setBigUint64(16, BigInt(top));
    trailerView.setBigUint64(24, BigInt(position));
    return concat([header, ...objects, offsetTable, trailer]);
}

/**
 * A bplist00 of a few hundred bytes whose top array holds 4 references to the next array, 40
 * levels deep: read naively, its references expand to 4^40 objects.
 */
export function expandingBinaryPlist(levels = 40): Uint8Array {
    const objects = Array.from({ length: levels }, (_, level) =>
        Uint8Array.of(0xa4, level + 1, level + 1, level + 1, level + 1),
    );
    objects.push(Uint8Array.of(0x10, 0x01));
    const header = new TextEncoder().encode("bplist00");
    const offsets: number[] = [];
    let position = header.length;
    for (const object of objects) {
        offsets.push(position);
        position += object.length;
    }
    const offsetTable = Uint8Array.from(offsets.flatMap(offset => [offset >> 8, offset & 0xff]));
    const trailer = new Uint8Array(32);
    trailer[6] = 2;
    trailer[7] = 1;
    trailer[15] = objects.length;
    trailer[30] = position >> 8;
    trailer[31] = position & 0xff;
    return concat([header, ...objects, offsetTable, trailer]);
}

function container(marker: number, count: number, refs: number[]): Uint8Array {
    const refBytes = new Uint8Array(refs.length * 2);
    const view = new DataView(refBytes.buffer);
    refs.forEach((ref, index) => view.setUint16(index * 2, ref));
    return concat([lengthMarker(marker, count), refBytes]);
}

function scalar(value: string | number | boolean | Date | Uint8Array): Uint8Array {
    if (typeof value === "boolean") return Uint8Array.of(value ? 0x09 : 0x08);
    if (typeof value === "number" && Number.isInteger(value)) {
        const bytes = new Uint8Array(9);
        bytes[0] = 0x13;
        new DataView(bytes.buffer).setBigInt64(1, BigInt(value));
        return bytes;
    }
    if (typeof value === "number") {
        const bytes = new Uint8Array(9);
        bytes[0] = 0x23;
        new DataView(bytes.buffer).setFloat64(1, value);
        return bytes;
    }
    if (value instanceof Date) {
        const bytes = new Uint8Array(9);
        bytes[0] = 0x33;
        new DataView(bytes.buffer).setFloat64(1, (value.getTime() - appleEpoch) / 1000);
        return bytes;
    }
    if (value instanceof Uint8Array) return concat([lengthMarker(0x40, value.length), value]);
    if (isAscii(value)) {
        return concat([lengthMarker(0x50, value.length), new TextEncoder().encode(value)]);
    }
    const units = new Uint8Array(value.length * 2);
    const view = new DataView(units.buffer);
    for (let index = 0; index < value.length; index++)
        view.setUint16(index * 2, value.charCodeAt(index));
    return concat([lengthMarker(0x60, value.length), units]);
}

function isAscii(text: string): boolean {
    for (let index = 0; index < text.length; index++)
        if (text.charCodeAt(index) > 0x7f) return false;
    return true;
}

function lengthMarker(marker: number, length: number): Uint8Array {
    if (length < 15) return Uint8Array.of(marker | length);
    const bytes = new Uint8Array(6);
    bytes[0] = marker | 0x0f;
    bytes[1] = 0x12;
    new DataView(bytes.buffer).setUint32(2, length);
    return bytes;
}

export function concat(parts: readonly Uint8Array[]): Uint8Array {
    const total = parts.reduce((sum, part) => sum + part.length, 0);
    const result = new Uint8Array(total);
    let offset = 0;
    for (const part of parts) {
        result.set(part, offset);
        offset += part.length;
    }
    return result;
}
