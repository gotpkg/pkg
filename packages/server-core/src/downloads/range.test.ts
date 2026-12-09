import fc from "fast-check";
import { describe, expect, it } from "vitest";

import { isServerError } from "../errors";
import { parseRange } from "./range";

function outcome(header: string | null, size: number) {
    try {
        return parseRange(header, size);
    } catch (error) {
        if (isServerError(error)) return { kind: error.code, headers: error.headers };
        throw error;
    }
}

describe("parseRange", () => {
    it("serves single ranges, suffixes and open ends", () => {
        expect(parseRange(null, 100)).toEqual({ kind: "full" });
        expect(parseRange("bytes=0-9", 100)).toEqual({ kind: "partial", start: 0, end: 9 });
        expect(parseRange("bytes=90-200", 100)).toEqual({ kind: "partial", start: 90, end: 99 });
        expect(parseRange("bytes=95-", 100)).toEqual({ kind: "partial", start: 95, end: 99 });
        expect(parseRange("bytes=-10", 100)).toEqual({ kind: "partial", start: 90, end: 99 });
        expect(parseRange("bytes=-500", 100)).toEqual({ kind: "partial", start: 0, end: 99 });
        expect(parseRange(" bytes = 1 - 2 ", 100)).toEqual({ kind: "partial", start: 1, end: 2 });
    });

    it("answers valid multi-range requests with the whole file", () => {
        expect(parseRange("bytes=0-1, 5-6", 100)).toEqual({ kind: "full" });
    });

    it("refuses unsatisfiable ranges with the file's length", () => {
        expect(outcome("bytes=100-", 100)).toEqual({
            kind: "download.range-unsatisfiable",
            headers: { "Content-Range": "bytes */100" },
        });
        expect(outcome("bytes=-0", 100)).toMatchObject({ kind: "download.range-unsatisfiable" });
    });

    it("refuses malformed ranges", () => {
        for (const header of [
            "bytes=",
            "bytes=a-b",
            "bytes=5-1",
            "bytes=1-2-3",
            "bytes=--1",
            "items=0-1",
            "bytes=0-1,",
            "bytes=1.5-2",
        ]) {
            expect(outcome(header, 100)).toMatchObject({ kind: "download.range-invalid" });
        }
    });

    it("never answers with bytes outside the file, and refuses only when the start is past its end", () => {
        fc.assert(
            fc.property(
                fc.nat({ max: 1000 }),
                fc.nat({ max: 1200 }),
                fc.option(fc.nat({ max: 1200 })),
                (size, start, end) => {
                    fc.pre(end === null || end >= start);
                    const result = outcome(`bytes=${start}-${end ?? ""}`, size);
                    const expected =
                        start >= size
                            ? { kind: "download.range-unsatisfiable" }
                            : { kind: "partial", start, end: Math.min(end ?? size - 1, size - 1) };
                    expect(result).toMatchObject(expected);
                },
            ),
        );
    });

    it("never fails with anything but a refusal, whatever the header", () => {
        fc.assert(
            fc.property(fc.string(), fc.nat({ max: 1000 }), (header, size) => {
                const result = outcome(`bytes=${header}`, size);
                const withinFile =
                    !("start" in result) ||
                    (result.start >= 0 && result.start <= result.end && result.end < size);
                expect(withinFile).toBe(true);
            }),
        );
    });
});
