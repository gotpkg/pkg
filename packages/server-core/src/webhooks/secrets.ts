import { base64, base64ToBytes } from "../encoding";
import type { RandomSource } from "../ports";
import { newSecret } from "../tokens";

/** A new signing secret, shown once, and what the server keeps of it. */
export interface IssuedWebhookSecret {
    readonly secret: string;
    readonly secretCiphertext: string;
    readonly secretPrefix: string;
}

const KEY_LABEL = "pkg webhook signing secret";
const NONCE_BYTES = 12;
const encoder = new TextEncoder();

/**
 * A `pkgw_` secret for the endpoint, encrypted with AES-256-GCM under a key derived from the auth
 * secret: the server signs with it, so it cannot keep only a hash. The endpoint ID is bound in, so
 * a ciphertext opens only for its own endpoint.
 */
export async function issueWebhookSecret(
    authSecret: string,
    random: RandomSource,
    endpointId: string,
): Promise<IssuedWebhookSecret> {
    const secret = newSecret(random, "pkgw_");
    const nonce = new Uint8Array(random.bytes(NONCE_BYTES));
    const sealed = await crypto.subtle.encrypt(
        { name: "AES-GCM", iv: nonce, additionalData: encoder.encode(endpointId) },
        await secretKey(authSecret),
        encoder.encode(secret),
    );
    const combined = new Uint8Array(NONCE_BYTES + sealed.byteLength);
    combined.set(nonce);
    combined.set(new Uint8Array(sealed), NONCE_BYTES);
    return { secret, secretCiphertext: base64(combined), secretPrefix: secret.slice(0, 12) };
}

/** The endpoint's secret; rejects when the ciphertext was not sealed for it under this key. */
export async function openWebhookSecret(
    authSecret: string,
    endpointId: string,
    secretCiphertext: string,
): Promise<string> {
    const bytes = base64ToBytes(secretCiphertext);
    if (!bytes || bytes.length <= NONCE_BYTES) throw new Error("Not a sealed webhook secret.");
    const plaintext = await crypto.subtle.decrypt(
        {
            name: "AES-GCM",
            iv: bytes.slice(0, NONCE_BYTES),
            additionalData: encoder.encode(endpointId),
        },
        await secretKey(authSecret),
        bytes.slice(NONCE_BYTES),
    );
    return new TextDecoder().decode(plaintext);
}

async function secretKey(authSecret: string): Promise<CryptoKey> {
    const base = await crypto.subtle.importKey("raw", encoder.encode(authSecret), "HKDF", false, [
        "deriveKey",
    ]);
    return crypto.subtle.deriveKey(
        { name: "HKDF", hash: "SHA-256", salt: new Uint8Array(0), info: encoder.encode(KEY_LABEL) },
        base,
        { name: "AES-GCM", length: 256 },
        false,
        ["encrypt", "decrypt"],
    );
}
