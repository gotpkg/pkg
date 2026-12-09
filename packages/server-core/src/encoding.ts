export function hex(bytes: Uint8Array): string {
    let text = "";
    for (const byte of bytes) text += byte.toString(16).padStart(2, "0");
    return text;
}

export function base64(bytes: Uint8Array): string {
    let binary = "";
    for (const byte of bytes) binary += String.fromCharCode(byte);
    return btoa(binary);
}

export function base64url(bytes: Uint8Array): string {
    return base64(bytes).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");
}

/** Standard padded base64, as in `Content-Digest`; null when it is not. */
export function base64ToBytes(text: string): Uint8Array | null {
    if (!/^[A-Za-z0-9+/]*={0,2}$/.test(text) || text.length % 4 !== 0) return null;
    const binary = atob(text);
    return Uint8Array.from(binary, character => character.charCodeAt(0));
}

const base32Alphabet = "abcdefghijklmnopqrstuvwxyz234567";

/** Lowercase RFC 4648 base32 without padding: compact, URL-safe and case-insensitive. */
export function base32(bytes: Uint8Array): string {
    let text = "";
    let buffer = 0;
    let bits = 0;
    for (const byte of bytes) {
        buffer = (buffer << 8) | byte;
        bits += 8;
        while (bits >= 5) {
            bits -= 5;
            text += base32Alphabet[(buffer >> bits) & 31];
        }
    }
    if (bits > 0) text += base32Alphabet[(buffer << (5 - bits)) & 31];
    return text;
}
