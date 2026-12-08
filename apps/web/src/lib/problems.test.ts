import { describe, expect, test } from "vitest";

import { hasProblemCode, hasStatus, needsRecentSignIn, problemMessage } from "./problems";

describe("problemMessage", () => {
    test("prefers a problem's detail, then its title, then Better Auth's message", () => {
        expect(problemMessage({ title: "Conflict", detail: "The build changed." })).toBe(
            "The build changed.",
        );
        expect(problemMessage({ title: "Conflict" })).toBe("Conflict");
        expect(problemMessage({ message: "Invalid code" })).toBe("Invalid code");
        expect(problemMessage(new TypeError("Failed to fetch"))).toBe(
            "Something went wrong. Please try again.",
        );
    });
});

describe("problem classification", () => {
    test("reads a problem's status and stable code", () => {
        const problem = { status: 409, code: "member.last-administrator", title: "Conflict" };

        expect(hasStatus(problem, 409)).toBe(true);
        expect(hasStatus(problem, 404)).toBe(false);
        expect(hasProblemCode(problem, "member.last-administrator")).toBe(true);
    });

    test("recognizes Better Auth's refusal of a session that is not recent", () => {
        expect(needsRecentSignIn({ code: "SESSION_NOT_FRESH", message: "…" })).toBe(true);
        expect(needsRecentSignIn({ code: "INVALID_CODE" })).toBe(false);
        expect(needsRecentSignIn(undefined)).toBe(false);
    });
});
