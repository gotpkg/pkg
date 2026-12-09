/** The secret in an authenticator app's `otpauth://` URI, grouped in fours for typing by hand. */
export function totpSetupKey(uri: string): string | undefined {
    let url: URL;
    try {
        url = new URL(uri);
    } catch {
        return undefined;
    }
    const secret = url.protocol === "otpauth:" ? url.searchParams.get("secret") : null;
    if (secret === null || secret === "") {
        return undefined;
    }
    return secret.match(/.{1,4}/g)!.join(" ");
}
