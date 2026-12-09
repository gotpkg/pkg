import { deflateRawSync } from "node:zlib";

import fc from "fast-check";
import { describe, expect, it } from "vitest";

import { isServerError, type ServerErrorCode } from "../errors";
import { buildZip, memorySource } from "../testing/fixtures/zip";
import { isSafeEntryPath, readCentralDirectory } from "./zip";
import { readEntry } from "./zip-entry";

const deflate = (data: Uint8Array) => new Uint8Array(deflateRawSync(data));
const limits = { maxEntries: 100, maxCentralDirectoryBytes: 64 * 1024 };
const text = (value: string) => new TextEncoder().encode(value);

async function refusal(promise: Promise<unknown>): Promise<ServerErrorCode | "resolved"> {
    try {
        await promise;
        return "resolved";
    } catch (error) {
        if (isServerError(error)) return error.code;
        throw error;
    }
}

describe("readCentralDirectory", () => {
    for (const zip64 of [false, true]) {
        it(`lists entries and reads stored and deflated data${zip64 ? " (ZIP64)" : ""}`, async () => {
            const archive = buildZip(
                [
                    { name: "Payload/", data: new Uint8Array() },
                    { name: "Payload/A.app/Info.plist", data: text("stored") },
                    {
                        name: "Payload/A.app/A",
                        data: text("x".repeat(5000)),
                        deflated: deflate(text("x".repeat(5000))),
                    },
                ],
                { zip64, comment: "archive comment" },
            );
            const source = memorySource(archive);
            const entries = await readCentralDirectory(source, limits);
            expect(entries.map(entry => [entry.name, entry.uncompressedSize])).toEqual([
                ["Payload/", 0],
                ["Payload/A.app/Info.plist", 6],
                ["Payload/A.app/A", 5000],
            ]);
            const [, plist, executable] = entries;
            if (!plist || !executable) throw new Error("missing entries");
            expect(await readEntry(source, plist, 100)).toEqual(text("stored"));
            expect(await readEntry(source, executable, 5000)).toEqual(text("x".repeat(5000)));
        });
    }

    it("reads only the archive's tail and central directory", async () => {
        const big = new Uint8Array(300_000);
        const archive = buildZip([
            { name: "Payload/A.app/Big", data: big },
            { name: "Payload/A.app/Info.plist", data: text("small") },
        ]);
        const source = memorySource(archive);
        await readCentralDirectory(source, limits);
        const bytesRead = source.reads.reduce((sum, range) => sum + range.length, 0);
        expect(bytesRead).toBeLessThan(70_000);
        expect(source.reads.every(range => range.offset > 200_000)).toBe(true);
    });

    it("refuses what is not a ZIP archive", async () => {
        const random = Uint8Array.from({ length: 4000 }, (_, index) => (index * 7919) % 251);
        expect(await refusal(readCentralDirectory(memorySource(random), limits))).toBe(
            "ipa.invalid-archive",
        );
        const archive = buildZip([{ name: "a", data: text("a") }], { declaredEntryCount: 2 });
        expect(await refusal(readCentralDirectory(memorySource(archive), limits))).toBe(
            "ipa.invalid-archive",
        );
        const encrypted = buildZip([{ name: "a", data: text("a"), encrypted: true }]);
        expect(await refusal(readCentralDirectory(memorySource(encrypted), limits))).toBe(
            "ipa.invalid-archive",
        );
    });

    it("refuses archives beyond its entry and directory bounds", async () => {
        const many = buildZip(Array.from({ length: 11 }, (_, index) => ({ name: `f${index}` })));
        expect(
            await refusal(readCentralDirectory(memorySource(many), { ...limits, maxEntries: 10 })),
        ).toBe("ipa.limits-exceeded");
        expect(
            await refusal(
                readCentralDirectory(memorySource(many), {
                    ...limits,
                    maxCentralDirectoryBytes: 100,
                }),
            ),
        ).toBe("ipa.limits-exceeded");
    });

    it("refuses unsafe entry paths anywhere in the archive", async () => {
        for (const name of ["../evil", "Payload/../../evil", "/abs", "C:/x", "a\\b", "a/./b"]) {
            const archive = buildZip([{ name: "Payload/A.app/Info.plist" }, { name }]);
            expect(await refusal(readCentralDirectory(memorySource(archive), limits))).toBe(
                "ipa.unsafe-path",
            );
        }
    });
});

describe("readEntry", () => {
    it("refuses entries declared or inflating past the bound", async () => {
        const archive = buildZip([
            { name: "big", data: new Uint8Array(2000), deflated: deflate(new Uint8Array(2000)) },
            {
                name: "bomb",
                data: new Uint8Array(100_000),
                deflated: deflate(new Uint8Array(100_000)),
                declaredSize: 10,
            },
        ]);
        const source = memorySource(archive);
        const [big, bomb] = await readCentralDirectory(source, limits);
        if (!big || !bomb) throw new Error("missing entries");
        expect(await refusal(readEntry(source, big, 1000))).toBe("ipa.limits-exceeded");
        expect(await refusal(readEntry(source, bomb, 1000))).toBe("ipa.limits-exceeded");
    });

    it("refuses corrupt compressed data", async () => {
        const archive = buildZip([
            {
                name: "a",
                data: text("hello hello hello"),
                deflated: deflate(text("hello hello hello")),
            },
        ]);
        const entries = await readCentralDirectory(memorySource(archive), limits);
        const entry = entries[0];
        if (!entry) throw new Error("missing entry");
        const corrupt = archive.slice();
        corrupt.fill(0xff, 31, 31 + entry.compressedSize);
        expect(await refusal(readEntry(memorySource(corrupt), entry, 1000))).toBe(
            "ipa.invalid-archive",
        );
    });
});

describe("isSafeEntryPath", () => {
    const segment = fc.oneof(
        fc.constantFrom("..", ".", "", "Payload", "A.app", "Info.plist", "C:", "a\\b"),
        fc.stringMatching(/^[A-Za-z0-9 ._-]{1,12}$/),
    );

    it("never accepts a path that could leave the extraction directory", () => {
        fc.assert(
            fc.property(
                fc.array(segment, { minLength: 1, maxLength: 6 }),
                fc.boolean(),
                (parts, absolute) => {
                    const path = `${absolute ? "/" : ""}${parts.join("/")}`;
                    if (!isSafeEntryPath(path)) return;
                    const directory = path.endsWith("/") ? path.slice(0, -1) : path;
                    const segments = directory.split("/");
                    expect(path.startsWith("/")).toBe(false);
                    expect(path.includes("\\")).toBe(false);
                    expect(
                        segments.every(part => part !== "" && part !== "." && part !== ".."),
                    ).toBe(true);
                    expect(/^[A-Za-z]:/.test(path)).toBe(false);
                },
            ),
        );
    });

    it("always accepts ordinary relative paths", () => {
        fc.assert(
            fc.property(
                fc.array(fc.stringMatching(/^[A-Za-z0-9_-][A-Za-z0-9 ._-]{0,11}$/), {
                    minLength: 1,
                    maxLength: 5,
                }),
                fc.boolean(),
                (parts, directory) => {
                    fc.pre(
                        parts.every(
                            part => part !== "." && part !== ".." && !/^[A-Za-z]:/.test(part),
                        ),
                    );
                    expect(isSafeEntryPath(parts.join("/") + (directory ? "/" : ""))).toBe(true);
                },
            ),
        );
    });
});
