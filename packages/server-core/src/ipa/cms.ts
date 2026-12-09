import { ServerError } from "../errors";
import { joinBytes } from "../streams/streams";

interface Element {
    readonly tag: number;
    readonly contentStart: number;
    /** Where the content ends; for indefinite lengths, before the end-of-contents octets. */
    readonly contentEnd: number;
    readonly end: number;
}

const signedDataOid = [0x2a, 0x86, 0x48, 0x86, 0xf7, 0x0d, 0x01, 0x07, 0x02];
const maxNesting = 32;

function invalid(): ServerError {
    return new ServerError(
        "ipa.metadata-invalid",
        "embedded.mobileprovision is not a signed provisioning profile.",
    );
}

/**
 * The content a CMS SignedData envelope carries: for embedded.mobileprovision, the profile's
 * plist. The signature is not verified; the server does not replace Apple's validation.
 */
export function signedContent(der: Uint8Array): Uint8Array {
    const contentInfo = only(der, element(der, 0, der.length, 0), 0x30);
    const [contentType, explicit] = children(der, contentInfo, 0);
    if (!contentType || contentType.tag !== 0x06 || !sameBytes(der, contentType, signedDataOid)) {
        throw invalid();
    }
    if (!explicit || explicit.tag !== 0xa0) throw invalid();
    const [signedData] = children(der, explicit, 1);
    if (!signedData || signedData.tag !== 0x30) throw invalid();
    const encapsulated = children(der, signedData, 2)[2];
    if (!encapsulated || encapsulated.tag !== 0x30) throw invalid();
    const wrapper = children(der, encapsulated, 3)[1];
    if (!wrapper || wrapper.tag !== 0xa0) throw invalid();
    const [octets] = children(der, wrapper, 4);
    if (!octets) throw invalid();
    return octetString(der, octets, 5);
}

function only(der: Uint8Array, node: Element, tag: number): Element {
    if (node.tag !== tag || node.end !== der.length) throw invalid();
    return node;
}

/** OCTET STRING contents, joining the segments of a constructed (BER) one. */
function octetString(der: Uint8Array, node: Element, depth: number): Uint8Array {
    if (node.tag === 0x04) return der.slice(node.contentStart, node.contentEnd);
    if (node.tag !== 0x24) throw invalid();
    const parts = children(der, node, depth).map(child => octetString(der, child, depth + 1));
    return joinBytes(
        parts,
        parts.reduce((sum, part) => sum + part.length, 0),
    );
}

function children(der: Uint8Array, parent: Element, depth: number): Element[] {
    if (depth > maxNesting || (parent.tag & 0x20) === 0) throw invalid();
    const found: Element[] = [];
    for (let at = parent.contentStart; at < parent.contentEnd;) {
        const child = element(der, at, parent.contentEnd, depth + 1);
        found.push(child);
        at = child.end;
    }
    return found;
}

function element(der: Uint8Array, at: number, limit: number, depth: number): Element {
    if (depth > maxNesting || at + 2 > limit) throw invalid();
    const tag = der[at] ?? 0;
    if ((tag & 0x1f) === 0x1f) throw invalid();
    const first = der[at + 1] ?? 0;
    if (first === 0x80) return indefinite(der, at, tag, limit, depth);
    let contentStart = at + 2;
    let length = first;
    if (first & 0x80) {
        const octets = first & 0x7f;
        if (octets === 0 || octets > 4 || contentStart + octets > limit) throw invalid();
        length = 0;
        for (let index = 0; index < octets; index++)
            length = length * 256 + (der[contentStart + index] ?? 0);
        contentStart += octets;
    }
    const contentEnd = contentStart + length;
    if (contentEnd > limit) throw invalid();
    return { tag, contentStart, contentEnd, end: contentEnd };
}

function indefinite(
    der: Uint8Array,
    at: number,
    tag: number,
    limit: number,
    depth: number,
): Element {
    if ((tag & 0x20) === 0) throw invalid();
    const contentStart = at + 2;
    for (let position = contentStart; position + 2 <= limit;) {
        if (der[position] === 0 && der[position + 1] === 0) {
            return { tag, contentStart, contentEnd: position, end: position + 2 };
        }
        position = element(der, position, limit, depth + 1).end;
    }
    throw invalid();
}

function sameBytes(der: Uint8Array, node: Element, expected: readonly number[]): boolean {
    const length = node.contentEnd - node.contentStart;
    return (
        length === expected.length &&
        expected.every((byte, index) => der[node.contentStart + index] === byte)
    );
}
