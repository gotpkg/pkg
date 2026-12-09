import { base32, base64url, hex } from "./encoding";
import type { RandomSource, Sha256 } from "./ports";

/** An opaque bearer secret: 32 random bytes, base64url, after an optional recognizable prefix. */
export function newSecret(random: RandomSource, prefix = ""): string {
    return prefix + base64url(random.bytes(32));
}

/** What the server keeps of a secret: its SHA-256, hex. */
export async function hashSecret(sha256: Sha256, secret: string): Promise<string> {
    return hex(await sha256.digest(new TextEncoder().encode(secret)));
}

/** A new opaque identifier such as `app_…`. */
export function newId(random: RandomSource, prefix: string): string {
    return `${prefix}_${base32(random.bytes(16))}`;
}
