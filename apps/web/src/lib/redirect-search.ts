import { z } from "zod";

/** Paths the server serves that are not pages: never a place to send a person after sign-in. */
const NOT_PAGES = /^\/(api|dl)(\/|$)/;

/**
 * `value` when it is a path on this origin, else undefined. `//host` and `/\host` are refused
 * because browsers read both as another origin.
 */
export function safeRedirectPath(value: string): string | undefined {
    if (!value.startsWith("/") || value.startsWith("//") || value.startsWith("/\\")) {
        return undefined;
    }
    if (NOT_PAGES.test(value)) {
        return undefined;
    }
    return value;
}

/** A page's `?redirect=`; an unsafe value is dropped rather than failing the page. */
export const redirectSearch = z
    .object({
        redirect: z
            .string()
            .optional()
            .catch(undefined)
            .transform(value => (value === undefined ? undefined : safeRedirectPath(value))),
    })
    .transform(({ redirect }) => (redirect === undefined ? {} : { redirect }));
