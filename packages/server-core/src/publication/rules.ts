import {
    type Compatibility,
    type CompatibilityChange,
    compatibilityChanges,
} from "../ipa/compatibility";
import { compareKeys, type Version } from "../versions/version";

/** What publication needs to know about an artifact already published for the app. */
export interface ReleaseRecord {
    readonly id: string;
    readonly version: string;
    readonly versionKey: string;
    readonly build: string;
    readonly buildKey: string;
    readonly sha256: string;
    readonly notes: string;
    readonly withdrawnAt: Date | null;
}

export interface Candidate {
    readonly version: Version;
    readonly build: Version;
    /** Null when the build does not exist yet. */
    readonly sha256: string | null;
    readonly compatibility: Compatibility | null;
}

export type PublicationProblemCode =
    | "publication.version-build-reused"
    | "publication.not-newer"
    | "publication.compatibility-change"
    | "publication.app-not-in-scope";

export interface PublicationProblem {
    readonly code: PublicationProblemCode;
    readonly detail: string;
}

export interface PublicationAssessment {
    /** Every reason publication would be refused, in the order publication reports them. */
    readonly problems: PublicationProblem[];
    /** The artifact already published for an equivalent version/build, withdrawn ones included. */
    readonly existing: ReleaseRecord | null;
    readonly newest: ReleaseRecord | null;
    readonly compatibilityChanges: CompatibilityChange[];
}

function compareRelease(
    a: Pick<ReleaseRecord, "versionKey" | "buildKey">,
    b: Pick<ReleaseRecord, "versionKey" | "buildKey">,
) {
    return compareKeys(a.versionKey, b.versionKey) || compareKeys(a.buildKey, b.buildKey);
}

export function newestRelease(releases: readonly ReleaseRecord[]): ReleaseRecord | null {
    return releases.reduce<ReleaseRecord | null>(
        (newest, release) =>
            newest === null || compareRelease(release, newest) > 0 ? release : newest,
        null,
    );
}

/**
 * Why a release could not be published as things stand. Version and build are compared
 * numerically, never by time or text. Identical bytes for an existing release are no problem:
 * publishing them returns that artifact. `baseline` is the compatibility of the build the
 * candidate would replace.
 */
export function publicationProblems(input: {
    readonly releases: readonly ReleaseRecord[];
    readonly candidate: Candidate;
    readonly baseline: Compatibility | null;
    readonly inScope: boolean;
}): PublicationAssessment {
    const { releases, candidate } = input;
    const key = { versionKey: candidate.version.key, buildKey: candidate.build.key };
    const existing = releases.find(release => compareRelease(release, key) === 0) ?? null;
    const newest = newestRelease(releases);
    const changes =
        input.baseline && candidate.compatibility
            ? compatibilityChanges(input.baseline, candidate.compatibility)
            : [];
    const problems: PublicationProblem[] = [];
    if (existing && existing.sha256 !== candidate.sha256) {
        problems.push({
            code: "publication.version-build-reused",
            detail: `Version ${existing.version} (${existing.build}) was already published with different contents. Use a new build number.`,
        });
    } else if (!existing && newest && compareRelease(key, newest) < 0) {
        problems.push({
            code: "publication.not-newer",
            detail: `Version ${candidate.version.text} (${candidate.build.text}) is not newer than ${newest.version} (${newest.build}).`,
        });
    }
    if (!existing && changes.length > 0) {
        problems.push({
            code: "publication.compatibility-change",
            detail: `The build changes ${changes.map(change => change.kind).join(", ")}, which can affect installed copies.`,
        });
    }
    if (!input.inScope) {
        problems.push({
            code: "publication.app-not-in-scope",
            detail: "The automation credential may not publish this app.",
        });
    }
    return { problems, existing, newest, compatibilityChanges: changes };
}
