import { ServerError } from "../errors";
import { joinBytes } from "../streams/streams";
import type { SanitizedImage } from "./sanitize";

/** Chunks that carry pixels or how to interpret their color; everything else is dropped. */
const keptChunks = new Set([
    "IHDR",
    "PLTE",
    "IDAT",
    "IEND",
    "tRNS",
    "cHRM",
    "gAMA",
    "iCCP",
    "sBIT",
    "sRGB",
    "cICP",
    "mDCV",
    "cLLI",
]);

function malformed(): ServerError {
    return new ServerError("image.malformed", "The PNG image is damaged.");
}

/** Copies the PNG's signature and kept chunks verbatim, stopping at IEND. */
export function sanitizePng(bytes: Uint8Array): SanitizedImage {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const kept: Uint8Array[] = [bytes.subarray(0, 8)];
    let width = 0;
    let height = 0;
    for (let at = 8; ;) {
        if (at + 12 > bytes.length) throw malformed();
        const length = view.getUint32(at);
        const end = at + 12 + length;
        if (end > bytes.length) throw malformed();
        const type = String.fromCharCode(...bytes.subarray(at + 4, at + 8));
        if (at === 8) {
            if (type !== "IHDR" || length !== 13) throw malformed();
            width = view.getUint32(at + 8);
            height = view.getUint32(at + 12);
        }
        const critical = type.charCodeAt(0) < 0x61;
        if (critical && !keptChunks.has(type)) throw malformed();
        if (keptChunks.has(type)) kept.push(bytes.subarray(at, end));
        if (type === "IEND") break;
        at = end;
    }
    if (width === 0 || height === 0) throw malformed();
    const total = kept.reduce((sum, part) => sum + part.length, 0);
    return { contentType: "image/png", bytes: joinBytes(kept, total), width, height };
}
