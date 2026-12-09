import { ServerError } from "../errors";
import { sanitizeJpeg } from "./jpeg";
import { sanitizePng } from "./png";

export type ImageType = "image/jpeg" | "image/png";

export interface ImageRules {
    readonly formats: readonly ImageType[];
    readonly maxBytes: number;
    readonly maxDimension: number;
}

export interface SanitizedImage {
    readonly contentType: ImageType;
    readonly bytes: Uint8Array;
    readonly width: number;
    readonly height: number;
}

function detect(bytes: Uint8Array): ImageType | null {
    const png = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
    if (png.every((byte, index) => bytes[index] === byte)) return "image/png";
    if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return "image/jpeg";
    return null;
}

/**
 * Accepts a JPEG or PNG identified by its content, within the byte and pixel bounds read from
 * its headers, and returns it with location and every other metadata block removed. Pixels are
 * copied, never decoded or re-encoded.
 */
export function sanitizeImage(bytes: Uint8Array, rules: ImageRules): SanitizedImage {
    if (bytes.length > rules.maxBytes) {
        throw new ServerError(
            "image.too-large",
            `The image is larger than ${rules.maxBytes} bytes.`,
        );
    }
    const type = detect(bytes);
    if (!type || !rules.formats.includes(type)) {
        throw new ServerError(
            "image.unsupported-type",
            `Use a ${rules.formats.map(format => format.slice(6).toUpperCase()).join(" or ")} image.`,
        );
    }
    const image = type === "image/png" ? sanitizePng(bytes) : sanitizeJpeg(bytes);
    if (image.width > rules.maxDimension || image.height > rules.maxDimension) {
        throw new ServerError(
            "image.dimensions-too-large",
            `The image is ${image.width}×${image.height}; the largest accepted is ${rules.maxDimension}×${rules.maxDimension}.`,
        );
    }
    return image;
}
