// Test support for the App Store Connect client: a throwaway key, and a fetch that answers as told.

export interface TestKey {
    readonly keys: CryptoKeyPair;
    /** The private half, as the PEM of a .p8 file. */
    readonly pem: string;
}

/** A fresh P-256 key pair. */
export async function generateTestKey(): Promise<TestKey> {
    const keys = (await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, [
        "sign",
        "verify",
    ])) as CryptoKeyPair;
    const pkcs8 = new Uint8Array(
        (await crypto.subtle.exportKey("pkcs8", keys.privateKey)) as ArrayBuffer,
    );
    const lines = btoa(String.fromCharCode(...pkcs8)).match(/.{1,64}/g) ?? [];
    return {
        keys,
        pem: `-----BEGIN PRIVATE KEY-----\n${lines.join("\n")}\n-----END PRIVATE KEY-----`,
    };
}

function base64urlBytes(part: string): Uint8Array {
    const base64 = part.replaceAll("-", "+").replaceAll("_", "/");
    const binary = atob(base64.padEnd(Math.ceil(base64.length / 4) * 4, "="));
    return Uint8Array.from(binary, character => character.charCodeAt(0));
}

const decodeJson = (part: string) =>
    JSON.parse(new TextDecoder().decode(base64urlBytes(part))) as Record<string, unknown>;

/** A JWT's header and claims, and whether `publicKey` verifies its ES256 signature. */
export async function decodeToken(token: string, publicKey: CryptoKey) {
    const [header = "", claims = "", signature = ""] = token.split(".");
    const verified = await crypto.subtle.verify(
        { name: "ECDSA", hash: "SHA-256" },
        publicKey,
        base64urlBytes(signature),
        new TextEncoder().encode(`${header}.${claims}`),
    );
    return { header: decodeJson(header), claims: decodeJson(claims), verified };
}

export interface SentRequest {
    readonly method: string;
    readonly url: URL;
    readonly authorization: string | null;
    readonly body: unknown;
}

/** A fetch that records each request and answers with the next answer, or throws it. */
export function scriptedFetch(...answers: (Response | Error)[]) {
    const sent: SentRequest[] = [];
    const fetch = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
        const request = new Request(input, init);
        const text = await request.text();
        sent.push({
            method: request.method,
            url: new URL(request.url),
            authorization: request.headers.get("Authorization"),
            body: text === "" ? null : (JSON.parse(text) as unknown),
        });
        const answer = answers.shift();
        if (answer === undefined) throw new Error(`Unexpected ${request.method} ${request.url}`);
        if (answer instanceof Error) throw answer;
        return answer;
    };
    return { fetch: fetch as typeof globalThis.fetch, sent };
}

export const jsonResponse = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), {
        status,
        headers: { "Content-Type": "application/json" },
    });
