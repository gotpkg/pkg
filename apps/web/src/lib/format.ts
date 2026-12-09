/** "1.2 (1765432100)": a build's version and build number, as Xcode and the CLI show them. */
export function formatVersion(release: { version: string; build: string }): string {
    return `${release.version} (${release.build})`;
}

const sizeFormat = new Intl.NumberFormat("en", { maximumFractionDigits: 2 });

/** Decimal units, as iOS reports app sizes. */
export function formatBytes(bytes: number): string {
    if (bytes < 1000) {
        return `${bytes} bytes`;
    }
    const units = ["kB", "MB", "GB", "TB"];
    let value = bytes / 1000;
    let unit = 0;
    while (value >= 1000 && unit < units.length - 1) {
        value /= 1000;
        unit += 1;
    }
    return `${sizeFormat.format(value)} ${units[unit]}`;
}

/**
 * A timestamp for reading: a date, or a date and time. `timeZone: "UTC"` names the zone, so a
 * server render that cannot know the reader's zone says which one it used.
 */
export function formatTimestamp(
    timestamp: string,
    { dateOnly = false, timeZone }: { dateOnly?: boolean; timeZone?: "UTC" } = {},
): string {
    return new Intl.DateTimeFormat("en", {
        year: "numeric",
        month: "short",
        day: "numeric",
        ...(dateOnly ? {} : { hour: "numeric", minute: "2-digit" }),
        ...(timeZone === undefined ? {} : { timeZone }),
        ...(timeZone !== undefined && !dateOnly ? { timeZoneName: "short" } : {}),
    }).format(new Date(timestamp));
}

const SIGNING_MODES: Record<string, string> = { development: "Development", "ad-hoc": "Ad hoc" };

export function signingModeLabel(mode: string): string {
    return SIGNING_MODES[mode] ?? mode;
}

const DEVICE_FAMILIES: Record<string, string> = { iphone: "iPhone", ipad: "iPad" };

export function deviceFamiliesLabel(families: readonly string[]): string {
    return families.map(family => DEVICE_FAMILIES[family] ?? family).join(", ");
}

/** "1 address", "3 addresses". */
export function formatCount(count: number, one: string, other: string): string {
    return `${count} ${count === 1 ? one : other}`;
}

const listFormats = {
    and: new Intl.ListFormat("en", { type: "conjunction" }),
    or: new Intl.ListFormat("en", { type: "disjunction" }),
};

/** "Lantern, Kite, and Boxie", or with "or": names for a sentence. */
export function formatList(items: readonly string[], joiner: "and" | "or" = "and"): string {
    return listFormats[joiner].format(items);
}

const MEMBER_STATES: Record<string, string> = {
    invited: "Invited",
    active: "Active",
    disabled: "Disabled",
};

/** An allow-list entry's state; an unknown one is shown as it is. */
export function memberStateLabel(state: string): string {
    return MEMBER_STATES[state] ?? state;
}
