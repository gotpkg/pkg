// A software WebAuthn authenticator for the contract suite: what a platform authenticator does in
// a passkey ceremony, in plain WebCrypto, so tests can drive Better Auth's real passkey
// endpoints without a browser. It makes one ES256 (P-256) key per credential, attests with `none`,
// and reports user presence and verification. Imported only by tests.
import { z } from "zod";

/** The part of `PublicKeyCredentialCreationOptionsJSON` a registration reads. */
const RegistrationOptions = z.object({
    challenge: z.string(),
    rp: z.object({ id: z.string().optional() }),
    user: z.object({ id: z.string() }),
});

/** The part of `PublicKeyCredentialRequestOptionsJSON` an authentication reads. */
const AuthenticationOptions = z.object({
    challenge: z.string(),
    rpId: z.string().optional(),
});

/** A `RegistrationResponseJSON`, as `navigator.credentials.create()` serializes. */
export type RegistrationResponse = {
    id: string;
    rawId: string;
    type: "public-key";
    response: { clientDataJSON: string; attestationObject: string; transports: string[] };
    clientExtensionResults: Record<string, never>;
    authenticatorAttachment: "platform";
};

/** An `AuthenticationResponseJSON`, as `navigator.credentials.get()` serializes. */
export type AuthenticationResponse = {
    id: string;
    rawId: string;
    type: "public-key";
    response: {
        clientDataJSON: string;
        authenticatorData: string;
        signature: string;
        userHandle: string;
    };
    clientExtensionResults: Record<string, never>;
    authenticatorAttachment: "platform";
};

type Credential = {
    id: Uint8Array;
    rpId: string;
    userHandle: string;
    privateKey: CryptoKey;
    counter: number;
};

// Authenticator data flags (WebAuthn §6.1): user present, user verified, attested credential data.
const USER_PRESENT = 0x01;
const USER_VERIFIED = 0x04;
const ATTESTED_CREDENTIAL = 0x40;

/** Holds the credentials it created, as a device holds its passkeys, for one web origin. */
export class SoftwareAuthenticator {
    readonly #credentials: Credential[] = [];

    constructor(readonly origin: string) {}

    /** Creates a credential for the options a server sent `navigator.credentials.create()`. */
    async register(json: unknown): Promise<RegistrationResponse> {
        const options = RegistrationOptions.parse(json);
        const rpId = options.rp.id ?? new URL(this.origin).hostname;
        const keys = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, [
            "sign",
            "verify",
        ]);
        if (!("privateKey" in keys)) {
            throw new Error("ECDSA key generation returned a single key, not a pair");
        }
        const jwk = await crypto.subtle.exportKey("jwk", keys.publicKey);
        if (jwk instanceof ArrayBuffer || jwk.x === undefined || jwk.y === undefined) {
            throw new Error("The public key has no JWK coordinates");
        }
        const id = crypto.getRandomValues(new Uint8Array(16));
        this.#credentials.push({
            id,
            rpId,
            userHandle: options.user.id,
            privateKey: keys.privateKey,
            counter: 0,
        });

        // The COSE_Key of an ES256 public key (RFC 9053): kty EC2, alg ES256, crv P-256, x, y.
        const publicKey = encodeCbor(
            new Map<number, CborValue>([
                [1, 2],
                [3, -7],
                [-1, 1],
                [-2, Buffer.from(jwk.x, "base64url")],
                [-3, Buffer.from(jwk.y, "base64url")],
            ]),
        );
        const authenticatorData = concat(
            await sha256(new TextEncoder().encode(rpId)),
            Uint8Array.of(USER_PRESENT | USER_VERIFIED | ATTESTED_CREDENTIAL),
            uint32(0),
            new Uint8Array(16), // AAGUID: none
            Uint8Array.of(id.length >> 8, id.length & 0xff),
            id,
            publicKey,
        );
        const attestationObject = encodeCbor(
            new Map<string, CborValue>([
                ["fmt", "none"],
                ["attStmt", new Map()],
                ["authData", authenticatorData],
            ]),
        );
        return {
            id: toBase64Url(id),
            rawId: toBase64Url(id),
            type: "public-key",
            response: {
                clientDataJSON: toBase64Url(this.#clientData("webauthn.create", options.challenge)),
                attestationObject: toBase64Url(attestationObject),
                transports: ["internal"],
            },
            clientExtensionResults: {},
            authenticatorAttachment: "platform",
        };
    }

    /** Signs the challenge a server sent `navigator.credentials.get()`, as the RP's credential. */
    async authenticate(json: unknown): Promise<AuthenticationResponse> {
        const options = AuthenticationOptions.parse(json);
        const rpId = options.rpId ?? new URL(this.origin).hostname;
        const credential = this.#credentials.find(candidate => candidate.rpId === rpId);
        if (credential === undefined) {
            throw new Error(`No credential for ${rpId}`);
        }
        credential.counter += 1;
        const authenticatorData = concat(
            await sha256(new TextEncoder().encode(rpId)),
            Uint8Array.of(USER_PRESENT | USER_VERIFIED),
            uint32(credential.counter),
        );
        const clientDataJSON = this.#clientData("webauthn.get", options.challenge);
        const signature = await crypto.subtle.sign(
            { name: "ECDSA", hash: "SHA-256" },
            credential.privateKey,
            concat(authenticatorData, await sha256(clientDataJSON)),
        );
        return {
            id: toBase64Url(credential.id),
            rawId: toBase64Url(credential.id),
            type: "public-key",
            response: {
                clientDataJSON: toBase64Url(clientDataJSON),
                authenticatorData: toBase64Url(authenticatorData),
                signature: toBase64Url(derSignature(new Uint8Array(signature))),
                userHandle: credential.userHandle,
            },
            clientExtensionResults: {},
            authenticatorAttachment: "platform",
        };
    }

    #clientData(type: "webauthn.create" | "webauthn.get", challenge: string): Uint8Array {
        const data = { type, challenge, origin: this.origin, crossOrigin: false };
        return new TextEncoder().encode(JSON.stringify(data));
    }
}

/** CBOR (RFC 8949) for the values attestation uses: integers, strings, byte strings and maps. */
type CborValue = number | string | Uint8Array | Map<number | string, CborValue>;

function encodeCbor(value: CborValue): Uint8Array {
    if (typeof value === "number") {
        return value >= 0 ? cborHead(0, value) : cborHead(1, -1 - value);
    }
    if (typeof value === "string") {
        const bytes = new TextEncoder().encode(value);
        return concat(cborHead(3, bytes.length), bytes);
    }
    if (value instanceof Uint8Array) {
        return concat(cborHead(2, value.length), value);
    }
    const entries = [...value].flatMap(([key, item]) => [encodeCbor(key), encodeCbor(item)]);
    return concat(cborHead(5, value.size), ...entries);
}

function cborHead(major: number, length: number): Uint8Array {
    const type = major << 5;
    if (length < 24) {
        return Uint8Array.of(type | length);
    }
    if (length < 0x100) {
        return Uint8Array.of(type | 24, length);
    }
    if (length < 0x10000) {
        return Uint8Array.of(type | 25, length >> 8, length & 0xff);
    }
    return concat(Uint8Array.of(type | 26), uint32(length));
}

/** WebCrypto signs ECDSA as r‖s; WebAuthn carries an ASN.1 DER `Ecdsa-Sig-Value`. */
function derSignature(raw: Uint8Array): Uint8Array {
    const integer = (bytes: Uint8Array) => {
        let start = 0;
        while (start < bytes.length - 1 && bytes[start] === 0) {
            start += 1;
        }
        const trimmed = bytes.subarray(start);
        const value = (trimmed[0] ?? 0) & 0x80 ? concat(Uint8Array.of(0), trimmed) : trimmed;
        return concat(Uint8Array.of(0x02, value.length), value);
    };
    const body = concat(integer(raw.subarray(0, 32)), integer(raw.subarray(32)));
    return concat(Uint8Array.of(0x30, body.length), body);
}

async function sha256(data: Uint8Array): Promise<Uint8Array> {
    return new Uint8Array(await crypto.subtle.digest("SHA-256", data.slice()));
}

function uint32(value: number): Uint8Array {
    return Uint8Array.of(value >>> 24, (value >>> 16) & 0xff, (value >>> 8) & 0xff, value & 0xff);
}

function concat(...parts: Uint8Array[]): Uint8Array<ArrayBuffer> {
    const result = new Uint8Array(parts.reduce((total, part) => total + part.length, 0));
    let offset = 0;
    for (const part of parts) {
        result.set(part, offset);
        offset += part.length;
    }
    return result;
}

function toBase64Url(bytes: Uint8Array): string {
    return Buffer.from(bytes).toString("base64url");
}
