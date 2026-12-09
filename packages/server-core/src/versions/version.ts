/** A version or build value: one to three dot-separated non-negative integers. */
export interface Version {
    /** As written. */
    readonly text: string;
    /** Sorts like the version when compared as text; equal for equivalent values. */
    readonly key: string;
}

export interface Release {
    readonly version: Version;
    readonly build: Version;
}

const componentDigits = 15;
const versionPattern = /^\d{1,15}(\.\d{1,15}){0,2}$/;

export function parseVersion(text: string): Version | null {
    if (!versionPattern.test(text)) return null;
    const components = text.split(".");
    while (components.length < 3) components.push("0");
    const key = components.map(component => component.padStart(componentDigits, "0")).join(".");
    return { text, key };
}

/** Negative, zero or positive as `a` is older than, equivalent to or newer than `b`. */
export function compareVersions(a: Version, b: Version): number {
    return compareKeys(a.key, b.key);
}

/** Orders by version, then by build. */
export function compareReleases(a: Release, b: Release): number {
    return compareVersions(a.version, b.version) || compareVersions(a.build, b.build);
}

/** Compares stored sort keys. */
export function compareKeys(a: string, b: string): number {
    if (a === b) return 0;
    return a < b ? -1 : 1;
}
