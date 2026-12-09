// The DER that profile signing reads (certificates, PKCS #8 keys) and writes (CMS signed data).
// Definite lengths only: DER has no other kind.
import { joinBytes } from "../streams/streams";

export interface DerNode {
    readonly tag: number;
    readonly start: number;
    readonly contentStart: number;
    readonly end: number;
}

/** The element at `at`, which must end by `limit`. Throws for anything that is not DER. */
export function derNode(bytes: Uint8Array, at = 0, limit = bytes.length): DerNode {
    const tag = bytes[at];
    const first = bytes[at + 1];
    if (tag === undefined || first === undefined || (tag & 0x1f) === 0x1f) throw notDer();
    let contentStart = at + 2;
    let length = first;
    if (first & 0x80) {
        const octets = first & 0x7f;
        if (octets === 0 || octets > 4 || contentStart + octets > limit) throw notDer();
        length = 0;
        for (let index = 0; index < octets; index++) {
            length = length * 256 + (bytes[contentStart + index] ?? 0);
        }
        contentStart += octets;
    }
    const end = contentStart + length;
    if (end > limit) throw notDer();
    return { tag, start: at, contentStart, end };
}

export function derChildren(bytes: Uint8Array, parent: DerNode): DerNode[] {
    if ((parent.tag & 0x20) === 0) throw notDer();
    const children: DerNode[] = [];
    for (let at = parent.contentStart; at < parent.end;) {
        const child = derNode(bytes, at, parent.end);
        children.push(child);
        at = child.end;
    }
    return children;
}

/** The whole element: tag, length and content. */
export function derTlv(bytes: Uint8Array, node: DerNode): Uint8Array {
    return bytes.subarray(node.start, node.end);
}

export function derContent(bytes: Uint8Array, node: DerNode): Uint8Array {
    return bytes.subarray(node.contentStart, node.end);
}

function notDer(): Error {
    return new Error("The profile-signing certificate or key is not valid DER.");
}

/** Encodes one element around its content. */
export function der(tag: number, ...contents: readonly Uint8Array[]): Uint8Array {
    const length = contents.reduce((sum, part) => sum + part.length, 0);
    const lengthOctets: number[] = [];
    for (let rest = length; rest > 0; rest = Math.floor(rest / 256)) {
        lengthOctets.unshift(rest % 256);
    }
    const header =
        length < 0x80
            ? Uint8Array.of(tag, length)
            : Uint8Array.of(tag, 0x80 | lengthOctets.length, ...lengthOctets);
    return joinBytes([header, ...contents], header.length + length);
}

export const derSequence = (...contents: readonly Uint8Array[]) => der(0x30, ...contents);

/** A SET OF, its elements in DER's order: by their encodings. */
export function derSetOf(elements: readonly Uint8Array[]): Uint8Array {
    return der(0x31, ...[...elements].sort(compareBytes));
}

function compareBytes(left: Uint8Array, right: Uint8Array): number {
    const length = Math.min(left.length, right.length);
    for (let index = 0; index < length; index++) {
        const difference = (left[index] ?? 0) - (right[index] ?? 0);
        if (difference !== 0) return difference;
    }
    return left.length - right.length;
}

/** An OBJECT IDENTIFIER from its dotted form, such as 1.2.840.113549.1.7.2. */
export function derOid(dotted: string): Uint8Array {
    const [first = 0, second = 0, ...rest] = dotted.split(".").map(Number);
    const octets: number[] = [];
    for (const arc of [first * 40 + second, ...rest]) {
        const base128 = [arc % 128];
        for (let value = Math.floor(arc / 128); value > 0; value = Math.floor(value / 128)) {
            base128.unshift(0x80 | (value % 128));
        }
        octets.push(...base128);
    }
    return der(0x06, Uint8Array.from(octets));
}

/** A non-negative INTEGER from its big-endian magnitude. */
export function derUnsigned(magnitude: Uint8Array): Uint8Array {
    let start = 0;
    while (start < magnitude.length - 1 && magnitude[start] === 0) start++;
    const trimmed = magnitude.subarray(start);
    const needsSignOctet = ((trimmed[0] ?? 0) & 0x80) !== 0;
    return der(0x02, ...(needsSignOctet ? [Uint8Array.of(0)] : []), trimmed);
}

/** UTCTime through 2049 and GeneralizedTime after, to the second, as X.509 and CMS use them. */
export function derTime(date: Date): Uint8Array {
    const iso = date.toISOString();
    const digits = iso.slice(0, 19).replaceAll(/[-T:]/g, "");
    const year = date.getUTCFullYear();
    return year < 2050
        ? der(0x17, new TextEncoder().encode(`${digits.slice(2)}Z`))
        : der(0x18, new TextEncoder().encode(`${digits}Z`));
}
