import { describe, expect, it } from "vitest";

import { expandingBinaryPlist } from "../testing/fixtures/plist";
import { parsePlist, PlistError } from "./plist";

describe("parsePlist of binary plists", () => {
    it("reads objects that several containers share", () => {
        const ones = [1, 1, 1, 1];

        expect(parsePlist(expandingBinaryPlist(2))).toEqual([ones, ones, ones, ones]);
    });

    it("refuses at once a small plist whose shared references expand without bound", () => {
        const expanding = expandingBinaryPlist();

        expect(expanding.length).toBeLessThan(400);
        expect(() => parsePlist(expanding)).toThrow(PlistError);
    });
});
