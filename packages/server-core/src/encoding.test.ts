import fc from "fast-check";
import { describe, expect, it } from "vitest";

import { base32, base64ToBytes, base64url, hex } from "./encoding";

describe("encodings", () => {
    it("match the platform's encoders", () => {
        fc.assert(
            fc.property(fc.uint8Array({ maxLength: 64 }), bytes => {
                const buffer = Buffer.from(bytes);
                expect(hex(bytes)).toBe(buffer.toString("hex"));
                expect(base64url(bytes)).toBe(buffer.toString("base64url"));
                expect(base64ToBytes(buffer.toString("base64"))).toEqual(bytes);
            }),
        );
    });

    it("refuses base64 that is not base64", () => {
        expect(base64ToBytes("not base64!")).toBeNull();
        expect(base64ToBytes("YQ")).toBeNull();
    });

    it("writes lowercase RFC 4648 base32 without padding", () => {
        expect(base32(new TextEncoder().encode("foobar"))).toBe("mzxw6ytboi");
        expect(base32(new Uint8Array(16))).toHaveLength(26);
    });
});
