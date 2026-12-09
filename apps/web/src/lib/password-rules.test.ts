import { describe, expect, test } from "vitest";

import { newPasswordProblem } from "./password-rules";

describe("newPasswordProblem", () => {
    test("accepts 12 to 256 characters typed the same twice", () => {
        expect(newPasswordProblem("correct horse", "correct horse")).toBeNull();
        expect(newPasswordProblem("x".repeat(256), "x".repeat(256))).toBeNull();
    });

    test("names the problem otherwise", () => {
        expect(newPasswordProblem("short", "short")).toBe("Use at least 12 characters.");
        expect(newPasswordProblem("x".repeat(257), "x".repeat(257))).toBe(
            "Use at most 256 characters.",
        );
        expect(newPasswordProblem("correct horse", "correct house")).toBe(
            "The two passwords are different.",
        );
    });
});
