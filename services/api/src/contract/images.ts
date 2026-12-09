// Small valid images for the profile-image and artwork cases, built rather than committed.

/**
 * An RGBA PNG carrying a tEXt chunk (metadata the server must strip). Its header claims `width` by
 * `height`; the pixel data stays one row, since the server checks dimensions without decoding.
 */
export async function pngWithText(
    text = "Comment\u0000taken at home",
    width = 1,
    height = 1,
): Promise<Uint8Array> {
    const header = new Uint8Array(13);
    const view = new DataView(header.buffer);
    view.setUint32(0, width);
    view.setUint32(4, height);
    header.set([8, 6, 0, 0, 0], 8);
    const pixels = await deflate(Uint8Array.of(0, 255, 0, 0, 255));
    return concat(
        Uint8Array.of(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a),
        chunk("IHDR", header),
        chunk("tEXt", new TextEncoder().encode(text)),
        chunk("IDAT", pixels),
        chunk("IEND", new Uint8Array()),
    );
}

function chunk(type: string, data: Uint8Array): Uint8Array {
    const typed = concat(new TextEncoder().encode(type), data);
    const result = new Uint8Array(12 + data.length);
    const view = new DataView(result.buffer);
    view.setUint32(0, data.length);
    result.set(typed, 4);
    view.setUint32(8 + data.length, crc32(typed));
    return result;
}

async function deflate(bytes: Uint8Array): Promise<Uint8Array> {
    const stream = new Blob([bytes.slice()]).stream().pipeThrough(new CompressionStream("deflate"));
    return new Uint8Array(await new Response(stream).arrayBuffer());
}

function crc32(bytes: Uint8Array): number {
    let crc = 0xffffffff;
    for (const byte of bytes) {
        crc ^= byte;
        for (let bit = 0; bit < 8; bit += 1) {
            crc = crc & 1 ? (crc >>> 1) ^ 0xedb88320 : crc >>> 1;
        }
    }
    return (crc ^ 0xffffffff) >>> 0;
}

function concat(...parts: Uint8Array[]): Uint8Array {
    const result = new Uint8Array(parts.reduce((total, part) => total + part.length, 0));
    let offset = 0;
    for (const part of parts) {
        result.set(part, offset);
        offset += part.length;
    }
    return result;
}
