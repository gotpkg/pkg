import { ServerError } from "../errors";
import { joinBytes } from "../streams/streams";
import type { SanitizedImage } from "./sanitize";

const startOfScan = 0xda;
const endOfImage = 0xd9;

function malformed(): ServerError {
    return new ServerError("image.malformed", "The JPEG image is damaged.");
}

/** Start-of-frame markers, which carry the image's dimensions. */
function isFrame(marker: number): boolean {
    return (
        marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc
    );
}

/**
 * Whether a segment describes the coded image or its colors: frames, tables, scans, restart
 * intervals, and the APP2 ICC profile and APP14 Adobe color transform. Exif, XMP, JFIF, MPF,
 * comments and every other application segment are dropped.
 */
function isKept(marker: number, payload: Uint8Array): boolean {
    if (marker === 0xe2) return startsWith(payload, "ICC_PROFILE\0");
    if (marker === 0xee) return startsWith(payload, "Adobe");
    if (marker >= 0xe0 && marker <= 0xef) return false;
    return marker !== 0xfe;
}

function startsWith(bytes: Uint8Array, prefix: string): boolean {
    for (let index = 0; index < prefix.length; index++) {
        if (bytes[index] !== prefix.charCodeAt(index)) return false;
    }
    return true;
}

/** Copies the JPEG's kept segments and entropy-coded data verbatim, stopping at EOI. */
export function sanitizeJpeg(bytes: Uint8Array): SanitizedImage {
    const kept: Uint8Array[] = [bytes.subarray(0, 2)];
    let dimensions: { width: number; height: number } | null = null;
    for (let at = 2; ;) {
        while (bytes[at] === 0xff && bytes[at + 1] === 0xff) at++;
        if (at + 2 > bytes.length || bytes[at] !== 0xff) throw malformed();
        const marker = bytes[at + 1] ?? 0;
        if (marker === endOfImage) {
            kept.push(bytes.subarray(at, at + 2));
            break;
        }
        if (at + 4 > bytes.length) throw malformed();
        const length = ((bytes[at + 2] ?? 0) << 8) | (bytes[at + 3] ?? 0);
        const end = at + 2 + length;
        if (length < 2 || end > bytes.length) throw malformed();
        const payload = bytes.subarray(at + 4, end);
        if (isFrame(marker) && !dimensions) dimensions = frameDimensions(payload);
        const segmentEnd = marker === startOfScan ? scanEnd(bytes, end) : end;
        if (isKept(marker, payload)) kept.push(bytes.subarray(at, segmentEnd));
        at = segmentEnd;
    }
    if (!dimensions) throw malformed();
    const total = kept.reduce((sum, part) => sum + part.length, 0);
    return { contentType: "image/jpeg", bytes: joinBytes(kept, total), ...dimensions };
}

function frameDimensions(payload: Uint8Array): { width: number; height: number } {
    if (payload.length < 5) throw malformed();
    const height = ((payload[1] ?? 0) << 8) | (payload[2] ?? 0);
    const width = ((payload[3] ?? 0) << 8) | (payload[4] ?? 0);
    if (width === 0 || height === 0) throw malformed();
    return { width, height };
}

/** The end of a scan's entropy-coded data: the next marker that is not stuffing or a restart. */
function scanEnd(bytes: Uint8Array, start: number): number {
    for (let at = start; at + 1 < bytes.length; at++) {
        if (bytes[at] !== 0xff) continue;
        const next = bytes[at + 1] ?? 0;
        if (next !== 0x00 && next !== 0xff && (next < 0xd0 || next > 0xd7)) return at;
    }
    throw malformed();
}
