import { describe, expect, test } from "vitest";

import { compatibilityNotice } from "./compatibility";

describe("compatibilityNotice", () => {
    test("explains what an iCloud environment change does to synced data", () => {
        expect(
            compatibilityNotice({
                kind: "icloud-environment",
                previous: ["Development"],
                current: ["Production"],
            }),
        ).toBe(
            "This build uses the Production iCloud environment instead of Development. Data synced in the Development environment will not appear in it.",
        );
    });

    test("lists added and removed values for container and group changes", () => {
        expect(
            compatibilityNotice({
                kind: "app-groups",
                previous: ["group.a", "group.b"],
                current: ["group.b", "group.c"],
            }),
        ).toBe(
            "App groups changed: added group.c; removed group.a. Data the app shares through a removed group will not be available to it.",
        );
    });

    test("describes an unknown kind of change without guessing its effect", () => {
        expect(compatibilityNotice({ kind: "something-new", previous: [], current: ["x"] })).toBe(
            "Entitlement something-new changed: added x.",
        );
    });
});
