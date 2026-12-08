/** A property list value. Dictionaries are Maps, so no key can reach an object prototype. */
export type PlistValue =
    | string
    | number
    | boolean
    | Date
    | Uint8Array
    | readonly PlistValue[]
    | PlistDict;

export type PlistDict = ReadonlyMap<string, PlistValue>;

export class PlistError extends Error {
    constructor(message: string) {
        super(message);
        this.name = "PlistError";
    }
}

/** Nesting deeper than this is refused rather than recursed into. */
export const maxPlistDepth = 64;

export function isDict(value: PlistValue | undefined): value is PlistDict {
    return value instanceof Map;
}

export function stringAt(dict: PlistDict, key: string): string | null {
    const value = dict.get(key);
    return typeof value === "string" ? value : null;
}

/** The strings of an array value (or a lone string); null when absent or of another type. */
export function stringsAt(dict: PlistDict, key: string): string[] | null {
    const value = dict.get(key);
    if (typeof value === "string") return [value];
    if (!Array.isArray(value)) return null;
    const strings = value.filter((item): item is string => typeof item === "string");
    return strings.length === value.length ? strings : null;
}
