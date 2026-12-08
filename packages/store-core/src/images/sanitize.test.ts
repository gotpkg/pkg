import { describe, expect, it } from "vitest";

import {
    fixtureJpeg,
    fixturePng,
    jpegFrame,
    pngChunk,
    pngHeader,
    pngSignature,
} from "../testing/fixtures/images";
import { concat } from "../testing/fixtures/plist";
import { type ImageRules, sanitizeImage } from "./sanitize";

const rules: ImageRules = {
    formats: ["image/jpeg", "image/png"],
    maxBytes: 4096,
    maxDimension: 1024,
};
const ascii = (text: string) => new TextEncoder().encode(text);
const contains = (haystack: Uint8Array, needle: string) =>
    Buffer.from(haystack).includes(Buffer.from(needle));

function refusal(bytes: Uint8Array, custom = rules) {
    try {
        sanitizeImage(bytes, custom);
        return "accepted";
    } catch (error) {
        return (error as { code?: string }).code;
    }
}

describe("sanitizeImage", () => {
    it("keeps a PNG's image data and color information and drops all other chunks", () => {
        const image = sanitizeImage(concat([fixturePng(), ascii("trailing")]), rules);
        expect(image).toMatchObject({ contentType: "image/png", width: 64, height: 64 });
        expect(image.bytes).toEqual(
            concat([
                pngSignature,
                pngHeader(64, 64),
                pngChunk("gAMA", Uint8Array.of(0, 0, 0xb1, 0x8f)),
                pngChunk("IDAT", Uint8Array.of(1, 2, 3, 4)),
                pngChunk("IEND"),
            ]),
        );
    });

    it("keeps a JPEG's image data and ICC profile and drops Exif, JFIF, MPF and comments", () => {
        const image = sanitizeImage(
            concat([fixtureJpeg(800, 600), ascii("appended depth map")]),
            rules,
        );
        expect(image).toMatchObject({ contentType: "image/jpeg", width: 800, height: 600 });
        expect(image.bytes).toEqual(fixtureJpeg(800, 600, false));
        for (const metadata of ["GPS", "JFIF", "MPF", "comment", "depth"])
            expect(contains(image.bytes, metadata)).toBe(false);
        expect(contains(image.bytes, "ICC_PROFILE")).toBe(true);
    });

    it("identifies the format by content only", () => {
        expect(refusal(ascii("GIF89a....."))).toBe("image.unsupported-type");
        expect(refusal(fixtureJpeg(), { ...rules, formats: ["image/png"] })).toBe(
            "image.unsupported-type",
        );
    });

    it("refuses images over the byte or pixel bounds", () => {
        expect(refusal(fixtureJpeg(), { ...rules, maxBytes: 50 })).toBe("image.too-large");
        expect(refusal(fixturePng(1025, 10))).toBe("image.dimensions-too-large");
        expect(refusal(fixtureJpeg(10, 1025))).toBe("image.dimensions-too-large");
    });

    it("refuses damaged images", () => {
        const png = fixturePng();
        expect(refusal(png.subarray(0, 40))).toBe("image.malformed");
        expect(refusal(concat([pngSignature, pngChunk("IDAT")]))).toBe("image.malformed");
        expect(
            refusal(concat([pngSignature, pngHeader(1, 1), pngChunk("ABCD"), pngChunk("IEND")])),
        ).toBe("image.malformed");
        expect(refusal(fixtureJpeg().subarray(0, 60))).toBe("image.malformed");
        expect(
            refusal(
                concat([Uint8Array.of(0xff, 0xd8), jpegFrame(0, 10), Uint8Array.of(0xff, 0xd9)]),
            ),
        ).toBe("image.malformed");
    });
});
