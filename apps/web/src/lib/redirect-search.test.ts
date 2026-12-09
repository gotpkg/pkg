import { describe, expect, test } from "vitest";

import { redirectSearch, safeRedirectPath } from "./redirect-search";

describe("safeRedirectPath", () => {
    test("keeps a path on this origin with its query and fragment", () => {
        expect(safeRedirectPath("/apps/abc?tab=history#top")).toBe("/apps/abc?tab=history#top");
    });

    test("refuses anything that could leave the origin", () => {
        for (const value of [
            "https://evil.example/",
            "//evil.example/path",
            "/\\evil.example",
            "javascript:alert(1)",
            "apps/abc",
            "",
        ]) {
            expect(safeRedirectPath(value), value).toBeUndefined();
        }
    });

    test("refuses an API or download URL, which is not a page", () => {
        expect(safeRedirectPath("/api/me")).toBeUndefined();
        expect(safeRedirectPath("/dl/token/app.ipa")).toBeUndefined();
    });
});

describe("redirectSearch", () => {
    test("drops an unsafe redirect instead of failing the page", () => {
        expect(redirectSearch.parse({ redirect: "https://evil.example/" })).toEqual({});
        expect(redirectSearch.parse({ redirect: "/profile" })).toEqual({ redirect: "/profile" });
        expect(redirectSearch.parse({})).toEqual({});
    });
});
