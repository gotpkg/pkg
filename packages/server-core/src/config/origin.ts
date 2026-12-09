/**
 * The canonical form of a server origin (`https://host[:port]`, lowercase, no path), or null.
 * Plain http is accepted only for loopback hosts, which browsers treat as secure for passkeys.
 */
export function canonicalOrigin(value: string): string | null {
    let url: URL;
    try {
        url = new URL(value);
    } catch {
        return null;
    }
    const hasOnlyOrigin =
        url.pathname === "/" &&
        url.username === "" &&
        url.password === "" &&
        !value.includes("?") &&
        !value.includes("#");
    if (!hasOnlyOrigin) return null;
    if (url.protocol === "https:") return url.origin;
    if (url.protocol === "http:" && isLocalDevelopmentOrigin(url.origin)) return url.origin;
    return null;
}

/** Whether the origin is a loopback host, where development may run without email or TLS. */
export function isLocalDevelopmentOrigin(origin: string): boolean {
    const { hostname } = new URL(origin);
    return (
        hostname === "localhost" ||
        hostname === "127.0.0.1" ||
        hostname === "[::1]" ||
        hostname.endsWith(".localhost")
    );
}
