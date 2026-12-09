// RFC 6238 TOTP codes from an otpauth:// URI, as an authenticator app computes them, for the
// contract suite's password sign-ins.

/** The current six-digit code for the URI Better Auth returned when TOTP was enabled. */
export async function totpCode(otpauthUri: string, now: Date = new Date()): Promise<string> {
    const url = new URL(otpauthUri);
    const secret = base32Decode(url.searchParams.get("secret") ?? "");
    const period = Number(url.searchParams.get("period") ?? "30");
    const digits = Number(url.searchParams.get("digits") ?? "6");
    const counter = Math.floor(now.getTime() / 1000 / period);
    const message = new Uint8Array(8);
    new DataView(message.buffer).setBigUint64(0, BigInt(counter));
    const key = await crypto.subtle.importKey(
        "raw",
        secret,
        { name: "HMAC", hash: "SHA-1" },
        false,
        ["sign"],
    );
    const mac = new Uint8Array(await crypto.subtle.sign("HMAC", key, message));
    const offset = (mac[mac.length - 1] ?? 0) & 0x0f;
    const binary = new DataView(mac.buffer).getUint32(offset) & 0x7fffffff;
    return String(binary % 10 ** digits).padStart(digits, "0");
}

function base32Decode(text: string): Uint8Array<ArrayBuffer> {
    const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
    const bytes: number[] = [];
    let buffer = 0;
    let bits = 0;
    for (const character of text.replace(/=+$/, "").toUpperCase()) {
        const value = alphabet.indexOf(character);
        if (value < 0) {
            throw new Error("The TOTP secret is not base32");
        }
        buffer = (buffer << 5) | value;
        bits += 5;
        if (bits >= 8) {
            bits -= 8;
            bytes.push((buffer >> bits) & 0xff);
        }
    }
    return Uint8Array.from(bytes);
}
