import { describe, expect, test } from "vitest";

import {
    formatBytes,
    formatCount,
    formatList,
    formatTimestamp,
    formatVersion,
    memberStateLabel,
    signingModeLabel,
} from "./format";

describe("formatVersion", () => {
    test("shows the version with its build", () => {
        expect(formatVersion({ version: "1.2", build: "1765432100" })).toBe("1.2 (1765432100)");
    });
});

describe("formatBytes", () => {
    test("uses decimal units like iOS does", () => {
        expect(formatBytes(512)).toBe("512 bytes");
        expect(formatBytes(48_300_000)).toBe("48.3 MB");
        expect(formatBytes(1_250_000_000)).toBe("1.25 GB");
    });
});

describe("signingModeLabel", () => {
    test("names the known modes and shows an unknown one as it is", () => {
        expect(signingModeLabel("development")).toBe("Development");
        expect(signingModeLabel("ad-hoc")).toBe("Ad hoc");
        expect(signingModeLabel("enterprise-ish")).toBe("enterprise-ish");
    });
});

describe("formatTimestamp", () => {
    test("names the zone when it is told to use UTC", () => {
        expect(formatTimestamp("2026-12-01T09:30:00.000Z", { timeZone: "UTC" })).toBe(
            "Dec 1, 2026, 9:30 AM UTC",
        );
        expect(
            formatTimestamp("2026-12-01T23:30:00.000Z", { timeZone: "UTC", dateOnly: true }),
        ).toBe("Dec 1, 2026");
    });
});

describe("formatCount", () => {
    test("uses the singular for one and the plural otherwise", () => {
        expect(formatCount(1, "address", "addresses")).toBe("1 address");
        expect(formatCount(0, "address", "addresses")).toBe("0 addresses");
        expect(formatCount(3, "app", "apps")).toBe("3 apps");
    });
});

describe("formatList", () => {
    test("joins names for a sentence with and, or with or", () => {
        expect(formatList(["Lantern"])).toBe("Lantern");
        expect(formatList(["Lantern", "Kite"])).toBe("Lantern and Kite");
        expect(formatList(["Lantern", "Kite", "Boxie"])).toBe("Lantern, Kite, and Boxie");
        expect(formatList(["Family", "Friends"], "or")).toBe("Family or Friends");
    });
});

describe("memberStateLabel", () => {
    test("names the known states and shows an unknown one as it is", () => {
        expect(memberStateLabel("invited")).toBe("Invited");
        expect(memberStateLabel("suspended")).toBe("suspended");
    });
});
