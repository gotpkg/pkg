import { describe, expect, test } from "vitest";

import { invitationToken } from "./invitation-token";

describe("invitationToken", () => {
    test("reads the token from the link's fragment", () => {
        expect(invitationToken("#token=abc_DEF-123")).toBe("abc_DEF-123");
        expect(invitationToken("#token=a%2Bb")).toBe("a+b");
    });

    test("is undefined without one", () => {
        expect(invitationToken("")).toBeUndefined();
        expect(invitationToken("#")).toBeUndefined();
        expect(invitationToken("#token=")).toBeUndefined();
        expect(invitationToken("#other=1")).toBeUndefined();
    });
});
