export interface CompatibilityChange {
    readonly kind: string;
    readonly previous: readonly string[];
    readonly current: readonly string[];
}

const NAMES: Record<string, { label: string; effect: string }> = {
    "icloud-containers": {
        label: "iCloud containers",
        effect: "Data synced through a removed container will not appear in the app.",
    },
    "aps-environment": {
        label: "The push notification environment",
        effect: "Notifications sent for the previous environment will not arrive.",
    },
    "app-groups": {
        label: "App groups",
        effect: "Data the app shares through a removed group will not be available to it.",
    },
    "keychain-access-groups": {
        label: "Keychain access groups",
        effect: "Passwords and keys saved in a removed group will not be available to the app.",
    },
    "associated-domains": {
        label: "Associated domains",
        effect: "Links and passwords for a removed domain will no longer open in the app.",
    },
};

function differences(change: CompatibilityChange): string {
    const added = change.current.filter(value => !change.previous.includes(value));
    const removed = change.previous.filter(value => !change.current.includes(value));
    return [
        added.length > 0 ? `added ${added.join(", ")}` : "",
        removed.length > 0 ? `removed ${removed.join(", ")}` : "",
    ]
        .filter(part => part !== "")
        .join("; ");
}

/** A sentence telling a member what a build's entitlement change does to the app's data. */
export function compatibilityNotice(change: CompatibilityChange): string {
    if (change.kind === "icloud-environment") {
        const previous = change.previous[0] ?? "no";
        const current = change.current[0] ?? "no";
        return `This build uses the ${current} iCloud environment instead of ${previous}. Data synced in the ${previous} environment will not appear in it.`;
    }
    const known = NAMES[change.kind];
    if (known === undefined) {
        return `Entitlement ${change.kind} changed: ${differences(change)}.`;
    }
    return `${known.label} changed: ${differences(change)}. ${known.effect}`;
}
