import { describe, expect, it } from "vitest";

import { iosMajorVersion } from "./ios-version";

const safari = (os: string, version: string) =>
    `Mozilla/5.0 (iPhone; CPU iPhone OS ${os} like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/${version} Mobile/15E148 Safari/604.1`;

describe("iosMajorVersion", () => {
    it("reads Safari's own version from iOS 26, whose OS token is frozen", () => {
        expect(iosMajorVersion(safari("18_6", "26.0"))).toBe(26);
        expect(iosMajorVersion(safari("18_7", "27.3"))).toBe(27);
    });

    it("reads the OS token before iOS 26", () => {
        expect(iosMajorVersion(safari("18_6", "18.6"))).toBe(18);
        expect(iosMajorVersion(safari("17_5_1", "17.5"))).toBe(17);
    });

    it("reads the OS token of other browsers, which report the real version", () => {
        const chrome =
            "Mozilla/5.0 (iPhone; CPU iPhone OS 27_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/142.0 Mobile/15E148 Safari/604.1";
        expect(iosMajorVersion(chrome)).toBe(27);
    });

    it("does not guess from a frozen-looking token without Safari's version", () => {
        const inApp =
            "Mozilla/5.0 (iPhone; CPU iPhone OS 18_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148";
        expect(iosMajorVersion(inApp)).toBeUndefined();
    });

    it("reads an iPad's OS token", () => {
        const ipad =
            "Mozilla/5.0 (iPad; CPU OS 16_7 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/16.6 Mobile/15E148 Safari/604.1";
        expect(iosMajorVersion(ipad)).toBe(16);
    });

    it("says nothing for other devices, including an iPad that presents itself as a Mac", () => {
        const mac =
            "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/27.0 Safari/605.1.15";
        expect(iosMajorVersion(mac)).toBeUndefined();
        expect(iosMajorVersion("Mozilla/5.0 (X11; Linux x86_64)")).toBeUndefined();
    });
});
