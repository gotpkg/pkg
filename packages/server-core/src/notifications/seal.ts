import { base64, base64ToBytes } from "../encoding";
import type { RandomSource } from "../ports";

/** What pkg's notification service extension shows in place of the generic alert. */
export interface NotificationDetails {
    readonly name: string;
    readonly version: string;
    readonly build: string;
    /** The release notes' first nonblank line, when there is one. */
    readonly notes?: string;
}

/** The opaque reference a sealed payload is bound to, so it cannot be moved to another one. */
export interface NotificationReference {
    readonly origin: string;
    readonly app: string;
    readonly artifact: string;
}

const NONCE_BYTES = 12;
const MAX_NOTES_CHARACTERS = 180;

export function notificationDetails(
    name: string,
    artifact: { readonly version: string; readonly build: string; readonly notes: string },
): NotificationDetails {
    const line = artifact.notes
        .split("\n")
        .map(text => text.trim())
        .find(text => text.length > 0);
    const characters = line ? Array.from(line) : [];
    const notes =
        characters.length > MAX_NOTES_CHARACTERS
            ? `${characters.slice(0, MAX_NOTES_CHARACTERS - 1).join("")}…`
            : line;
    return { name, version: artifact.version, build: artifact.build, ...(notes ? { notes } : {}) };
}

/**
 * Seals `details` with AES-256-GCM under a subscription's content key: base64 of the nonce, the
 * ciphertext and the tag, with `reference` as additional authenticated data. Apple's push
 * service, which carries the payload, sees only this.
 */
export async function sealNotificationDetails(
    contentKey: string,
    details: NotificationDetails,
    reference: NotificationReference,
    random: RandomSource,
): Promise<string> {
    const keyBytes = base64ToBytes(contentKey);
    if (keyBytes?.length !== 32) throw new Error("A content key is 32 bytes in base64.");
    // Copies backed by a plain ArrayBuffer, which is what Web Crypto takes.
    const key = await crypto.subtle.importKey("raw", new Uint8Array(keyBytes), "AES-GCM", false, [
        "encrypt",
    ]);
    const nonce = new Uint8Array(random.bytes(NONCE_BYTES));
    const sealed = await crypto.subtle.encrypt(
        {
            name: "AES-GCM",
            iv: nonce,
            additionalData: new TextEncoder().encode(
                [reference.origin, reference.app, reference.artifact].join("\n"),
            ),
        },
        key,
        new TextEncoder().encode(JSON.stringify(details)),
    );
    const combined = new Uint8Array(NONCE_BYTES + sealed.byteLength);
    combined.set(nonce);
    combined.set(new Uint8Array(sealed), NONCE_BYTES);
    return base64(combined);
}
