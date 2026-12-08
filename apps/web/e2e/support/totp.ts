import { createHmac } from "node:crypto";

const BASE32 = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";

function base32Decode(text: string): Buffer {
    let bits = "";
    for (const character of text.replace(/[\s=]/g, "").toUpperCase()) {
        const value = BASE32.indexOf(character);
        if (value < 0) {
            throw new Error(`Not base32: ${character}`);
        }
        bits += value.toString(2).padStart(5, "0");
    }
    const bytes = bits.match(/.{8}/g) ?? [];
    return Buffer.from(bytes.map(byte => Number.parseInt(byte, 2)));
}

/** The RFC 6238 code (SHA-1, 30 seconds, 6 digits) an authenticator app would show. */
export function totpCode(secret: string, at: Date = new Date()): string {
    const counter = Buffer.alloc(8);
    counter.writeBigUInt64BE(BigInt(Math.floor(at.getTime() / 30_000)));
    const mac = createHmac("sha1", base32Decode(secret)).update(counter).digest();
    const offset = mac[mac.length - 1]! & 0xf;
    const value = (mac.readUInt32BE(offset) & 0x7fffffff) % 1_000_000;
    return String(value).padStart(6, "0");
}
