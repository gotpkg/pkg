import { base64ToBytes, base64url } from "./encoding";
import { ServerError } from "./errors";

export interface PageRequest {
    /** Opaque, from the previous page's `nextCursor`. */
    readonly cursor?: string;
    /** 1 to 100; default 50. */
    readonly limit?: number;
}

export interface Page<T> {
    readonly items: T[];
    readonly nextCursor: string | null;
}

export type CursorKey = readonly (string | number)[];

export function pageLimit(request: PageRequest): number {
    const limit = request.limit ?? 50;
    if (!Number.isInteger(limit) || limit < 1 || limit > 100) {
        throw new ServerError("request.invalid", "limit must be between 1 and 100.");
    }
    return limit;
}

/** The position after which the next page starts, or null for the first page. */
export function cursorKey(request: PageRequest, arity: number): CursorKey | null {
    if (request.cursor === undefined) return null;
    const invalid = new ServerError(
        "pagination.invalid-cursor",
        "The cursor is not one this list issued.",
    );
    const padded = request.cursor.replaceAll("-", "+").replaceAll("_", "/");
    const bytes = base64ToBytes(padded + "=".repeat((4 - (padded.length % 4)) % 4));
    if (!bytes) throw invalid;
    let key: unknown;
    try {
        key = JSON.parse(new TextDecoder().decode(bytes));
    } catch {
        throw invalid;
    }
    const valid =
        Array.isArray(key) &&
        key.length === arity &&
        key.every(part => typeof part === "string" || typeof part === "number");
    if (!valid) throw invalid;
    return key as CursorKey;
}

/** A page from up to `limit + 1` rows read in order; the extra row only signals a next page. */
export function pageOf<Row, Item>(
    rows: readonly Row[],
    limit: number,
    keyOf: (row: Row) => CursorKey,
    present: (row: Row) => Item,
): Page<Item> {
    const visible = rows.slice(0, limit);
    const last = visible.at(-1);
    const nextCursor =
        rows.length > limit && last !== undefined
            ? base64url(new TextEncoder().encode(JSON.stringify(keyOf(last))))
            : null;
    return { items: visible.map(present), nextCursor };
}
