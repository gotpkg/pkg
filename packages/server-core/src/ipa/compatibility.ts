import { type PlistDict, stringsAt } from "../plist/plist";
import type { SigningMode } from "./inspection";

/** Entitlements whose change between builds can cost an installed copy its data or behavior. */
export interface Compatibility {
    readonly icloudContainers: string[];
    /** Development or Production; null when the app does not use iCloud. */
    readonly icloudEnvironment: string | null;
    readonly apsEnvironment: string | null;
    readonly appGroups: string[];
    readonly keychainAccessGroups: string[];
    readonly associatedDomains: string[];
}

export type CompatibilityKind =
    | "icloud-containers"
    | "icloud-environment"
    | "aps-environment"
    | "app-groups"
    | "keychain-access-groups"
    | "associated-domains";

export interface CompatibilityChange {
    readonly kind: CompatibilityKind;
    readonly previous: string[];
    readonly current: string[];
}

const sorted = (values: Iterable<string>) => [...new Set(values)].sort();

/** The compatibility set of signed entitlements; `signingMode` decides iCloud's default environment. */
export function compatibilityOf(entitlements: PlistDict, signingMode: SigningMode): Compatibility {
    const strings = (key: string) => stringsAt(entitlements, key) ?? [];
    const icloudContainers = sorted([
        ...strings("com.apple.developer.icloud-container-identifiers"),
        ...strings("com.apple.developer.ubiquity-container-identifiers"),
    ]);
    const usesIcloud =
        icloudContainers.length > 0 || strings("com.apple.developer.icloud-services").length > 0;
    const declaredEnvironment =
        strings("com.apple.developer.icloud-container-environment")[0] ?? null;
    return {
        icloudContainers,
        // Without the entitlement, development-signed apps use Development and others Production.
        icloudEnvironment: usesIcloud
            ? (declaredEnvironment ??
              (signingMode === "development" ? "Development" : "Production"))
            : null,
        apsEnvironment: strings("aps-environment")[0] ?? null,
        appGroups: sorted(strings("com.apple.security.application-groups")),
        keychainAccessGroups: sorted(strings("keychain-access-groups")),
        associatedDomains: sorted(strings("com.apple.developer.associated-domains")),
    };
}

function valuesOf(compatibility: Compatibility, kind: CompatibilityKind): readonly string[] {
    const single = (value: string | null) => (value === null ? [] : [value]);
    switch (kind) {
        case "icloud-containers":
            return compatibility.icloudContainers;
        case "icloud-environment":
            return single(compatibility.icloudEnvironment);
        case "aps-environment":
            return single(compatibility.apsEnvironment);
        case "app-groups":
            return compatibility.appGroups;
        case "keychain-access-groups":
            return compatibility.keychainAccessGroups;
        case "associated-domains":
            return compatibility.associatedDomains;
    }
}

const kinds: readonly CompatibilityKind[] = [
    "icloud-containers",
    "icloud-environment",
    "aps-environment",
    "app-groups",
    "keychain-access-groups",
    "associated-domains",
];

/**
 * What differs between the build being replaced and the new one; empty when nothing does. Each
 * list compares as a set: a client may report entitlements in signing order, while the server
 * keeps them sorted.
 */
export function compatibilityChanges(
    previous: Compatibility,
    current: Compatibility,
): CompatibilityChange[] {
    return kinds.flatMap(kind => {
        const before = sorted(valuesOf(previous, kind));
        const after = sorted(valuesOf(current, kind));
        const same =
            before.length === after.length &&
            before.every((value, index) => value === after[index]);
        return same ? [] : [{ kind, previous: before, current: after }];
    });
}
