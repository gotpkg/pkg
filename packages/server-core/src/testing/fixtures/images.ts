import { concat } from "./plist";

const ascii = (text: string) => new TextEncoder().encode(text);

export function pngChunk(type: string, data: Uint8Array = new Uint8Array()): Uint8Array {
    const header = new Uint8Array(8);
    const view = new DataView(header.buffer);
    view.setUint32(0, data.length);
    header.set(ascii(type), 4);
    return concat([header, data, new Uint8Array(4)]);
}

export function pngHeader(width: number, height: number): Uint8Array {
    const data = new Uint8Array(13);
    const view = new DataView(data.buffer);
    view.setUint32(0, width);
    view.setUint32(4, height);
    data[8] = 8;
    data[9] = 6;
    return pngChunk("IHDR", data);
}

export const pngSignature = Uint8Array.of(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a);

/** A PNG laid out like a phone photo export, metadata included. */
export function fixturePng(width = 64, height = 64, metadata = true): Uint8Array {
    return concat([
        pngSignature,
        pngHeader(width, height),
        ...(metadata
            ? [pngChunk("tEXt", ascii("Comment\0hello")), pngChunk("eXIf", ascii("GPS 51.5N"))]
            : []),
        pngChunk("gAMA", Uint8Array.of(0, 0, 0xb1, 0x8f)),
        pngChunk("IDAT", Uint8Array.of(1, 2, 3, 4)),
        pngChunk("IEND"),
    ]);
}

export function jpegSegment(marker: number, payload: Uint8Array): Uint8Array {
    const header = Uint8Array.of(
        0xff,
        marker,
        (payload.length + 2) >> 8,
        (payload.length + 2) & 0xff,
    );
    return concat([header, payload]);
}

export function jpegFrame(width: number, height: number): Uint8Array {
    return jpegSegment(
        0xc0,
        Uint8Array.of(8, height >> 8, height & 0xff, width >> 8, width & 0xff, 1, 1, 0x11, 0),
    );
}

/** A JPEG laid out like a phone photo: JFIF, Exif with GPS, ICC profile, MPF, comment. */
export function fixtureJpeg(width = 64, height = 64, metadata = true): Uint8Array {
    return concat([
        Uint8Array.of(0xff, 0xd8),
        ...(metadata
            ? [
                  jpegSegment(0xe0, ascii("JFIF\0\x01\x02\0\0\x01\0\x01\0\0")),
                  jpegSegment(0xe1, ascii("Exif\0\0GPSLatitude=51.5")),
                  jpegSegment(0xe2, ascii("MPF\0more images")),
                  jpegSegment(0xfe, ascii("a comment")),
              ]
            : []),
        jpegSegment(0xe2, ascii("ICC_PROFILE\0\x01\x01colors")),
        jpegSegment(0xdb, new Uint8Array(65)),
        jpegFrame(width, height),
        jpegSegment(0xc4, new Uint8Array(20)),
        jpegSegment(0xda, Uint8Array.of(1, 1, 0, 0, 0x3f, 0)),
        Uint8Array.of(0x12, 0xff, 0x00, 0x34, 0xff, 0xd0, 0x56),
        Uint8Array.of(0xff, 0xd9),
    ]);
}
