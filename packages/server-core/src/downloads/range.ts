import { ServerError } from "../errors";

/** Which bytes to send; `end` is inclusive. */
export type RangeSelection =
    | { readonly kind: "full" }
    | { readonly kind: "partial"; readonly start: number; readonly end: number };

function invalid(): ServerError {
    return new ServerError(
        "download.range-invalid",
        "The Range header is not a valid bytes range.",
    );
}

/**
 * Interprets a Range header for a file of `size` bytes. A single satisfiable range is served
 * partially; a valid request for several ranges gets the whole file; a range starting past the
 * end is refused with the file's length.
 */
export function parseRange(header: string | null, size: number): RangeSelection {
    if (header === null || header.trim() === "") return { kind: "full" };
    const match = /^\s*bytes\s*=(.*)$/i.exec(header);
    if (!match) throw invalid();
    const specs = (match[1] ?? "").split(",").map(spec => parseSpec(spec.trim()));
    if (specs.length > 1) return { kind: "full" };
    const [spec] = specs;
    if (!spec) throw invalid();
    const unsatisfiable = () =>
        new ServerError("download.range-unsatisfiable", `The file has ${size} bytes.`, {
            headers: { "Content-Range": `bytes */${size}` },
        });
    if (spec.suffix !== null) {
        if (spec.suffix === 0 || size === 0) throw unsatisfiable();
        return { kind: "partial", start: Math.max(0, size - spec.suffix), end: size - 1 };
    }
    if (spec.start >= size) throw unsatisfiable();
    return { kind: "partial", start: spec.start, end: Math.min(spec.end ?? size - 1, size - 1) };
}

type Spec =
    | { readonly suffix: number; readonly start: 0; readonly end: null }
    | { readonly suffix: null; readonly start: number; readonly end: number | null };

function parseSpec(spec: string): Spec {
    const match = /^(\d*)\s*-\s*(\d*)$/.exec(spec);
    if (!match) throw invalid();
    const [, first = "", last = ""] = match;
    if (first === "" && last === "") throw invalid();
    if (first === "") return { suffix: Number(last), start: 0, end: null };
    const start = Number(first);
    const end = last === "" ? null : Number(last);
    if (
        !Number.isSafeInteger(start) ||
        (end !== null && (!Number.isSafeInteger(end) || end < start))
    )
        throw invalid();
    return { suffix: null, start, end };
}
