import fc from "fast-check";
import { describe, expect, it } from "vitest";

import type { Compatibility } from "../ipa/compatibility";
import { parseVersion } from "../versions/version";
import { publicationProblems, type ReleaseRecord } from "./rules";

const none: Compatibility = {
    icloudContainers: [],
    icloudEnvironment: null,
    apsEnvironment: null,
    appGroups: [],
    keychainAccessGroups: [],
    associatedDomains: [],
};

function release(
    version: string,
    build: string,
    sha256 = "a",
    id = `${version}+${build}`,
): ReleaseRecord {
    const v = parseVersion(version);
    const b = parseVersion(build);
    if (!v || !b) throw new Error("unparsed");
    return {
        id,
        version,
        versionKey: v.key,
        build,
        buildKey: b.key,
        sha256,
        notes: "",
        withdrawnAt: null,
    };
}

function candidate(
    version: string,
    build: string,
    sha256: string | null = "b",
    compatibility: Compatibility | null = null,
) {
    const v = parseVersion(version);
    const b = parseVersion(build);
    if (!v || !b) throw new Error("unparsed");
    return { version: v, build: b, sha256, compatibility };
}

const codes = (result: ReturnType<typeof publicationProblems>) =>
    result.problems.map(problem => problem.code);

describe("publicationProblems", () => {
    it("refuses an equivalent version/build with other bytes, even withdrawn", () => {
        const withdrawn = { ...release("1.0", "5"), withdrawnAt: new Date() };
        const result = publicationProblems({
            releases: [withdrawn],
            candidate: candidate("1.0.0", "5.0"),
            baseline: null,
            inScope: true,
        });
        expect(codes(result)).toEqual(["publication.version-build-reused"]);
        expect(result.existing?.id).toBe(withdrawn.id);
    });

    it("finds the existing artifact for identical bytes without a problem", () => {
        const result = publicationProblems({
            releases: [release("1.0", "5", "b")],
            candidate: candidate("1.0", "5", "b"),
            baseline: null,
            inScope: true,
        });
        expect(codes(result)).toEqual([]);
        expect(result.existing?.id).toBe("1.0+5");
    });

    it("refuses a version/build that is not newer than the newest", () => {
        const releases = [release("1.10", "1"), release("1.9", "50")];
        expect(
            codes(
                publicationProblems({
                    releases,
                    candidate: candidate("1.9", "99"),
                    baseline: null,
                    inScope: true,
                }),
            ),
        ).toEqual(["publication.not-newer"]);
        expect(
            codes(
                publicationProblems({
                    releases,
                    candidate: candidate("1.10", "2"),
                    baseline: null,
                    inScope: true,
                }),
            ),
        ).toEqual([]);
    });

    it("reports compatibility changes against the baseline", () => {
        const result = publicationProblems({
            releases: [],
            candidate: candidate("1", "1", "b", { ...none, icloudEnvironment: "Production" }),
            baseline: { ...none, icloudEnvironment: "Development" },
            inScope: false,
        });
        expect(codes(result)).toEqual([
            "publication.compatibility-change",
            "publication.app-not-in-scope",
        ]);
        expect(result.compatibilityChanges).toEqual([
            { kind: "icloud-environment", previous: ["Development"], current: ["Production"] },
        ]);
    });

    it("never accepts a release that is not newer, and always accepts one newer than all", () => {
        const versionText = fc
            .array(fc.nat({ max: 20 }), { minLength: 1, maxLength: 3 })
            .map(parts => parts.join("."));
        fc.assert(
            fc.property(
                fc.array(fc.tuple(versionText, versionText), { maxLength: 6 }),
                versionText,
                versionText,
                (pairs, version, build) => {
                    const releases = pairs.map(([v, b], index) => release(v, b, "a", `r${index}`));
                    const next = candidate(version, build, "fresh");
                    const result = publicationProblems({
                        releases,
                        candidate: next,
                        baseline: null,
                        inScope: true,
                    });
                    const newer = releases.every(
                        existing =>
                            next.version.key > existing.versionKey ||
                            (next.version.key === existing.versionKey &&
                                next.build.key > existing.buildKey),
                    );
                    expect(result.problems.length === 0).toBe(newer);
                },
            ),
        );
    });
});
