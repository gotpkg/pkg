const FALLBACK = "Something went wrong. Please try again.";

function field(value: unknown, name: string): unknown {
    return typeof value === "object" && value !== null && name in value
        ? (value as Record<string, unknown>)[name]
        : undefined;
}

/**
 * A sentence for a failed request: an RFC 9457 problem's `detail` or `title` from the store API, or
 * Better Auth's `message`. A thrown error, such as a network failure, gets a generic sentence.
 */
export function problemMessage(problem: unknown): string {
    if (problem instanceof Error) {
        return FALLBACK;
    }
    for (const name of ["detail", "title", "message"]) {
        const value = field(problem, name);
        if (typeof value === "string" && value !== "") {
            return value;
        }
    }
    return FALLBACK;
}

export function hasStatus(problem: unknown, status: number): boolean {
    return field(problem, "status") === status;
}

export function hasProblemCode(problem: unknown, code: string): boolean {
    return field(problem, "code") === code;
}

/** Better Auth refused a credential change because the session is older than 10 minutes. */
export function needsRecentSignIn(problem: unknown): boolean {
    return hasProblemCode(problem, "SESSION_NOT_FRESH");
}
