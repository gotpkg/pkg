import type { AstroCookies } from "astro";

const MAX_AGE_SECONDS = 300;

/**
 * Hands `value` to the next page the browser opens at `path`, once. A page that creates a secret,
 * such as a publishing credential or an invitation link, shows it after redirecting rather than
 * in the response to its form, so reloading the page never posts the form again. The value
 * travels in an HttpOnly cookie for that page alone, which `takeFlash` deletes as it reads it.
 */
export function setFlash(
    cookies: AstroCookies,
    url: URL,
    path: string,
    name: string,
    value: unknown,
): void {
    cookies.set(`flash-${name}`, JSON.stringify(value), {
        path,
        httpOnly: true,
        sameSite: "strict",
        secure: url.protocol === "https:",
        maxAge: MAX_AGE_SECONDS,
    });
}

/** The value `setFlash` handed this page under `name`, or undefined; it is gone afterwards. */
export function takeFlash(cookies: AstroCookies, path: string, name: string): unknown {
    const cookie = cookies.get(`flash-${name}`);
    if (cookie === undefined) {
        return undefined;
    }
    cookies.delete(`flash-${name}`, { path });
    try {
        return JSON.parse(cookie.value) as unknown;
    } catch {
        return undefined;
    }
}
