/** The largest profile photo the server accepts. */
export const MAX_IMAGE_BYTES = 2 * 1024 * 1024;

const QUALITIES = [0.9, 0.8, 0.7, 0.6, 0.5, 0.4];

/**
 * The first encoding, from the highest JPEG quality down, that fits the server's limit. A 1024 by
 * 1024 JPEG fits long before the lowest quality; a photo that still does not fit is refused here
 * rather than by the server after the upload.
 */
export async function encodeWithinLimit(encode: (quality: number) => Promise<Blob>): Promise<Blob> {
    for (const quality of QUALITIES) {
        const blob = await encode(quality);
        if (blob.size <= MAX_IMAGE_BYTES) {
            return blob;
        }
    }
    throw new Error("This photo is larger than 2 MB even at low quality. Choose another photo.");
}
