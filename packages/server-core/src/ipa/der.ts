/** One BER/DER element of a buffer, by offsets into it. */
export interface DerElement {
    readonly tag: number;
    readonly contentStart: number;
    /** Where the content ends; for indefinite lengths, before the end-of-contents octets. */
    readonly contentEnd: number;
    readonly end: number;
}

/** The bytes are not the structure the reader expected; callers say what that means. */
export class DerError extends Error {
    override name = "DerError";
}

const maxNesting = 32;

/** The buffer as exactly one element with this tag. */
export function wholeElement(der: Uint8Array, tag: number): DerElement {
    const node = elementAt(der, 0, der.length, 0);
    if (node.tag !== tag || node.end !== der.length) throw new DerError("unexpected element");
    return node;
}

export function childrenOf(der: Uint8Array, parent: DerElement, depth: number): DerElement[] {
    if (depth > maxNesting || (parent.tag & 0x20) === 0) throw new DerError("not constructed");
    const found: DerElement[] = [];
    for (let at = parent.contentStart; at < parent.contentEnd;) {
        const child = elementAt(der, at, parent.contentEnd, depth + 1);
        found.push(child);
        at = child.end;
    }
    return found;
}

export function contentOf(der: Uint8Array, node: DerElement): Uint8Array {
    return der.slice(node.contentStart, node.contentEnd);
}

export function hasContent(
    der: Uint8Array,
    node: DerElement,
    expected: readonly number[],
): boolean {
    const length = node.contentEnd - node.contentStart;
    return (
        length === expected.length &&
        expected.every((byte, index) => der[node.contentStart + index] === byte)
    );
}

function elementAt(der: Uint8Array, at: number, limit: number, depth: number): DerElement {
    if (depth > maxNesting || at + 2 > limit) throw new DerError("truncated element");
    const tag = der[at] ?? 0;
    if ((tag & 0x1f) === 0x1f) throw new DerError("multi-byte tag");
    const first = der[at + 1] ?? 0;
    if (first === 0x80) return indefinite(der, at, tag, limit, depth);
    let contentStart = at + 2;
    let length = first;
    if (first & 0x80) {
        const octets = first & 0x7f;
        if (octets === 0 || octets > 4 || contentStart + octets > limit)
            throw new DerError("bad length");
        length = 0;
        for (let index = 0; index < octets; index++)
            length = length * 256 + (der[contentStart + index] ?? 0);
        contentStart += octets;
    }
    const contentEnd = contentStart + length;
    if (contentEnd > limit) throw new DerError("element runs past its parent");
    return { tag, contentStart, contentEnd, end: contentEnd };
}

function indefinite(
    der: Uint8Array,
    at: number,
    tag: number,
    limit: number,
    depth: number,
): DerElement {
    if ((tag & 0x20) === 0) throw new DerError("indefinite primitive");
    const contentStart = at + 2;
    for (let position = contentStart; position + 2 <= limit;) {
        if (der[position] === 0 && der[position + 1] === 0) {
            return { tag, contentStart, contentEnd: position, end: position + 2 };
        }
        position = elementAt(der, position, limit, depth + 1).end;
    }
    throw new DerError("no end-of-contents");
}
