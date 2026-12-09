import fc from "fast-check";
import { describe, expect, it } from "vitest";

import { binaryPlist, concat, type FixtureValue, xmlPlist } from "../testing/fixtures/plist";
import { parsePlist, PlistError, type PlistValue } from "./plist";

function plain(value: PlistValue): unknown {
    if (value instanceof Map) {
        return Object.fromEntries([...value].map(([key, entry]) => [key, plain(entry)]));
    }
    if (Array.isArray(value)) return value.map(plain);
    return value;
}

const text = (source: string) => new TextEncoder().encode(source);

const fixtureValue: fc.Arbitrary<FixtureValue> = fc.letrec<{ value: FixtureValue }>(tie => ({
    value: fc.oneof(
        { depthSize: "small", withCrossShrink: true },
        fc.string({ unit: "grapheme" }),
        fc.integer(),
        fc.boolean(),
        fc
            .date({
                min: new Date("1990-01-01T00:00:00Z"),
                max: new Date("2100-01-01T00:00:00Z"),
                noInvalidDate: true,
            })
            .map(date => new Date(Math.floor(date.getTime() / 1000) * 1000)),
        fc.uint8Array({ maxLength: 40 }),
        fc.array(tie("value"), { maxLength: 4 }),
        fc.dictionary(fc.string({ maxLength: 8 }), tie("value"), { maxKeys: 4 }),
    ),
})).value;

describe("parsePlist", () => {
    it("always reads back what the XML and binary encoders wrote", () => {
        fc.assert(
            fc.property(fixtureValue, value => {
                expect(plain(parsePlist(xmlPlist(value)))).toEqual(value);
                expect(plain(parsePlist(binaryPlist(value)))).toEqual(value);
            }),
            { numRuns: 300 },
        );
    });

    it("reads XML entities, CDATA, comments and empty elements", () => {
        const parsed = parsePlist(
            text(`<?xml version="1.0"?>
<!-- a comment -->
<plist version="1.0"><dict>
  <key>a&amp;b</key><string>&lt;&#65;&#x42;&quot;&apos;&gt;</string>
  <key>c</key><string><![CDATA[<raw>]]></string>
  <key>empty</key><string/>
  <key>list</key><array/>
  <key>nested</key><dict/>
  <key>real</key><real>1.5</real>
</dict></plist>`),
        );
        expect(plain(parsed)).toEqual({
            "a&b": "<AB\"'>",
            c: "<raw>",
            empty: "",
            list: [],
            nested: {},
            real: 1.5,
        });
    });

    it("keeps keys such as __proto__ as ordinary data", () => {
        const own = parsePlist(
            text("<plist><dict><key>__proto__</key><string>x</string></dict></plist>"),
        );
        expect(own instanceof Map && own.get("__proto__")).toBe("x");
    });

    it("refuses malformed XML", () => {
        for (const source of [
            "<plist><dict><key>a</key></dict></plist>",
            "<plist><string>unterminated</plist>",
            "<plist><unknown/></plist>",
            "<plist><integer>1.5</integer></plist>",
            "<plist><dict><string>no key</string></dict></plist>",
            "<plist><string>a &bogus; b</string></plist>",
            "not a plist",
        ]) {
            expect(() => parsePlist(text(source))).toThrow(PlistError);
        }
    });

    it("refuses nesting deeper than its bound", () => {
        const deep = "<array>".repeat(200) + "</array>".repeat(200);
        expect(() => parsePlist(text(`<plist>${deep}</plist>`))).toThrow(PlistError);
    });

    it("refuses truncated, out-of-range and cyclic binary plists", () => {
        const valid = binaryPlist({ a: [1, 2] });
        expect(() => parsePlist(valid.subarray(0, valid.length - 4))).toThrow(PlistError);
        const outOfRange = valid.slice();
        outOfRange[valid.length - 32 + 23] = 200; // top object index
        expect(() => parsePlist(outOfRange)).toThrow(PlistError);
        // An array (object 0) whose only element refers to itself.
        const header = text("bplist00");
        const array = Uint8Array.of(0xa1, 0x00, 0x00);
        const offsets = Uint8Array.of(0, 0, 0, 8);
        const trailer = new Uint8Array(32);
        trailer[6] = 4;
        trailer[7] = 2;
        trailer[15] = 1;
        trailer[31] = 11;
        expect(() => parsePlist(concat([header, array, offsets, trailer]))).toThrow(PlistError);
    });
});
