/**
 * The visitor's cookies as one page request changes them. A page that signs someone in, or out,
 * calls the API more than once: each call must carry the cookies the API set on the calls before
 * it, as the browser would.
 */
export class CookieJar {
    readonly #cookies = new Map<string, string>();

    /** Starts from a request's `Cookie` header. */
    constructor(header: string | null) {
        for (const pair of header?.split(";") ?? []) {
            const separator = pair.indexOf("=");
            if (separator > 0) {
                this.#cookies.set(
                    pair.slice(0, separator).trim(),
                    pair.slice(separator + 1).trim(),
                );
            }
        }
    }

    /** Applies one `Set-Cookie` value: sets the cookie, or deletes it when it has expired. */
    apply(setCookie: string, now: Date = new Date()): void {
        const [pair = "", ...attributes] = setCookie.split(";");
        const separator = pair.indexOf("=");
        if (separator <= 0) {
            return;
        }
        const name = pair.slice(0, separator).trim();
        if (expired(attributes, now)) {
            this.#cookies.delete(name);
        } else {
            this.#cookies.set(name, pair.slice(separator + 1).trim());
        }
    }

    /** The `Cookie` header for the next request, or null when there are no cookies. */
    header(): string | null {
        if (this.#cookies.size === 0) {
            return null;
        }
        return [...this.#cookies].map(([name, value]) => `${name}=${value}`).join("; ");
    }
}

function expired(attributes: readonly string[], now: Date): boolean {
    for (const attribute of attributes) {
        const separator = attribute.indexOf("=");
        const name = attribute
            .slice(0, separator < 0 ? undefined : separator)
            .trim()
            .toLowerCase();
        const value = separator < 0 ? "" : attribute.slice(separator + 1).trim();
        if (name === "max-age") {
            return Number(value) <= 0;
        }
        if (name === "expires" && Date.parse(value) <= now.getTime()) {
            return true;
        }
    }
    return false;
}
