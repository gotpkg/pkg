import { problemMessage } from "./problems";

/** What a step of signing in came to, from Better Auth's answer. */
export type SignInOutcome =
    | { kind: "signed-in" }
    /** Signing in continues an authorization request, at this URL. */
    | { kind: "continue"; url: string }
    /** A correct password: the authenticator code comes next. */
    | { kind: "needs-code" }
    | { kind: "refused"; message: string };

function field(value: unknown, name: string): unknown {
    return typeof value === "object" && value !== null ? Reflect.get(value, name) : undefined;
}

/** Reads a sign-in answer, whose shape Better Auth's OpenAPI document does not describe fully. */
export function signInOutcome(result: { data?: unknown; error?: unknown }): SignInOutcome {
    const { data, error } = result;
    if (data === undefined || data === null) {
        return { kind: "refused", message: problemMessage(error) };
    }
    const url = field(data, "url");
    if (field(data, "redirect") === true && typeof url === "string") {
        return { kind: "continue", url };
    }
    if (field(data, "twoFactorRedirect") === true) {
        return { kind: "needs-code" };
    }
    return { kind: "signed-in" };
}
