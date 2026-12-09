import fc from "fast-check";
import { describe, expect, it } from "vitest";

import { compareReleases, compareVersions, parseVersion } from "./version";

const component = fc.bigInt({ min: 0n, max: 10n ** 15n - 1n });
const components = fc.array(component, { minLength: 1, maxLength: 3 });
const leadingZeros = fc.nat({ max: 2 });

function render(parts: bigint[], zeros = 0): string {
    return parts.map(part => `${"0".repeat(zeros)}${part}`.slice(-15).padStart(1, "0")).join(".");
}

function numericCompare(a: bigint[], b: bigint[]): number {
    for (let index = 0; index < 3; index++) {
        const left = a[index] ?? 0n;
        const right = b[index] ?? 0n;
        if (left !== right) return left < right ? -1 : 1;
    }
    return 0;
}

describe("parseVersion", () => {
    it("accepts one to three numeric components and nothing else", () => {
        for (const text of ["1", "1.2", "1.2.3", "0", "007.0", "202612081530"]) {
            expect(parseVersion(text)?.text).toBe(text);
        }
        for (const text of [
            "",
            "1.",
            ".1",
            "1.2.3.4",
            "1.a",
            "v1",
            " 1",
            "1-2",
            "1.2 ",
            "1234567890123456",
        ]) {
            expect(parseVersion(text)).toBeNull();
        }
    });

    it("always orders numerically, missing components counting as zero", () => {
        fc.assert(
            fc.property(components, components, leadingZeros, (a, b, zeros) => {
                const left = parseVersion(render(a, zeros));
                const right = parseVersion(render(b));
                expect(left).not.toBeNull();
                expect(right).not.toBeNull();
                if (!left || !right) return;
                expect(Math.sign(compareVersions(left, right))).toBe(numericCompare(a, b));
                // The stored sort key orders the same way when compared as text.
                expect(Math.sign(left.key.localeCompare(right.key, "en"))).toBe(
                    numericCompare(a, b),
                );
            }),
        );
    });

    it("never orders lexically", () => {
        const older = parseVersion("1.9");
        const newer = parseVersion("1.10");
        if (!older || !newer) throw new Error("unparsed");
        expect(compareVersions(newer, older)).toBeGreaterThan(0);
        const short = parseVersion("2");
        const long = parseVersion("2.0.0");
        if (!short || !long) throw new Error("unparsed");
        expect(compareVersions(short, long)).toBe(0);
        expect(short.key).toBe(long.key);
    });
});

describe("compareReleases", () => {
    it("compares the version first and the build only between equal versions", () => {
        const release = (version: string, build: string) => {
            const parsedVersion = parseVersion(version);
            const parsedBuild = parseVersion(build);
            if (!parsedVersion || !parsedBuild) throw new Error("unparsed");
            return { version: parsedVersion, build: parsedBuild };
        };
        expect(compareReleases(release("1.1", "1"), release("1.0", "99"))).toBeGreaterThan(0);
        expect(compareReleases(release("1.0", "10"), release("1.0.0", "9"))).toBeGreaterThan(0);
        expect(compareReleases(release("1.0", "1"), release("1", "1.0"))).toBe(0);
    });
});
