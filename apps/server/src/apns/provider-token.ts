import { createPrivateKey, type KeyObject, sign } from "node:crypto";

import type { ApnsCredentials } from "./types";

// Apple refuses tokens older than an hour and throttles refreshes more often than every 20 minutes.
const ROTATE_AFTER_MS = 45 * 60_000;

export interface ProviderToken {
    /** The token to send now: the cached one, or a fresh one once the cached one is due. */
    current(): string;
    /** Drops `token` after APNs reported it expired, unless it was already replaced. */
    expire(token: string): void;
}

export function createProviderToken(
    credentials: ApnsCredentials,
    now: () => number,
): ProviderToken {
    const key = readSigningKey(credentials.privateKey);
    let cached: { token: string; issuedAt: number } | undefined;

    return {
        current() {
            const time = now();
            if (cached === undefined || time - cached.issuedAt >= ROTATE_AFTER_MS) {
                cached = { token: signToken(credentials, key, time), issuedAt: time };
            }
            return cached.token;
        },
        expire(token) {
            if (cached?.token === token) cached = undefined;
        },
    };
}

function readSigningKey(pem: string): KeyObject {
    const key = createPrivateKey(pem);
    if (key.asymmetricKeyType !== "ec" || key.asymmetricKeyDetails?.namedCurve !== "prime256v1") {
        throw new Error("The APNs signing key must be the P-256 (ES256) .p8 key Apple issued.");
    }
    return key;
}

function signToken(credentials: ApnsCredentials, key: KeyObject, time: number): string {
    const header = base64url({ alg: "ES256", kid: credentials.keyId });
    const claims = base64url({ iss: credentials.teamId, iat: Math.floor(time / 1000) });
    const signature = sign("sha256", Buffer.from(`${header}.${claims}`), {
        key,
        dsaEncoding: "ieee-p1363",
    });
    return `${header}.${claims}.${signature.toString("base64url")}`;
}

function base64url(value: object): string {
    return Buffer.from(JSON.stringify(value)).toString("base64url");
}
