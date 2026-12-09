import { AppleDeveloperError } from "@gotpkg/server-core";

export interface AppStoreConnectKey {
    readonly issuerId: string;
    readonly keyId: string;
    /** PEM (PKCS #8) of the .p8 file. */
    readonly privateKey: string;
}

/** Apple refuses tokens that expire more than 20 minutes after they were issued. */
const lifetimeSeconds = 15 * 60;
/** A token this close to expiring is replaced, so no request carries one that expires on the way. */
const renewBeforeSeconds = 5 * 60;

/** Signs App Store Connect's ES256 tokens and reuses each until shortly before it expires. */
export function appStoreConnectToken(
    key: AppStoreConnectKey,
    now: () => Date,
): () => Promise<string> {
    let signingKey: Promise<CryptoKey> | undefined;
    let cached: { readonly token: string; readonly expiresAt: number } | undefined;
    return async () => {
        const issuedAt = Math.floor(now().getTime() / 1000);
        if (cached && cached.expiresAt - issuedAt > renewBeforeSeconds) return cached.token;
        signingKey ??= importSigningKey(key.privateKey);
        const expiresAt = issuedAt + lifetimeSeconds;
        const header = encodeJson({ alg: "ES256", kid: key.keyId, typ: "JWT" });
        const claims = encodeJson({
            iss: key.issuerId,
            iat: issuedAt,
            exp: expiresAt,
            aud: "appstoreconnect-v1",
        });
        const signature = await crypto.subtle.sign(
            { name: "ECDSA", hash: "SHA-256" },
            await signingKey,
            new TextEncoder().encode(`${header}.${claims}`),
        );
        cached = {
            token: `${header}.${claims}.${base64url(new Uint8Array(signature))}`,
            expiresAt,
        };
        return cached.token;
    };
}

async function importSigningKey(pem: string): Promise<CryptoKey> {
    const body = pem.replace(/-----(BEGIN|END) PRIVATE KEY-----/g, "").replace(/\s+/g, "");
    try {
        const der = Uint8Array.from(atob(body), character => character.charCodeAt(0));
        return await crypto.subtle.importKey(
            "pkcs8",
            der,
            { name: "ECDSA", namedCurve: "P-256" },
            false,
            ["sign"],
        );
    } catch {
        throw new AppleDeveloperError(
            "permanent",
            "The App Store Connect key is not the P-256 private key of a .p8 file.",
        );
    }
}

function encodeJson(value: object): string {
    return base64url(new TextEncoder().encode(JSON.stringify(value)));
}

function base64url(bytes: Uint8Array): string {
    let binary = "";
    for (const byte of bytes) binary += String.fromCharCode(byte);
    return btoa(binary).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");
}
