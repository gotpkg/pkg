const LABEL = "pkg-server apns-sender v1";

/**
 * The bearer secret between the Worker and its APNs sender Container, derived from the server's
 * auth secret so operators configure nothing more: hex HMAC-SHA256 of a fixed label.
 */
export async function apnsSenderSecret(authSecret: string): Promise<string> {
    const encoder = new TextEncoder();
    const key = await crypto.subtle.importKey(
        "raw",
        encoder.encode(authSecret),
        { name: "HMAC", hash: "SHA-256" },
        false,
        ["sign"],
    );
    const mac = new Uint8Array(await crypto.subtle.sign("HMAC", key, encoder.encode(LABEL)));
    return Array.from(mac, byte => byte.toString(16).padStart(2, "0")).join("");
}
