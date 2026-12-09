import { describe, expect, it } from "vitest";

import { pkgStatus, presentedRegistration } from "./status";

const now = new Date("2026-12-08T12:00:00.000Z");
const row = (
    state: "pending" | "processing" | "enabled" | "failed",
    detail: string | null = null,
) => ({
    state,
    detail,
    updatedAt: now,
});

describe("presentedRegistration", () => {
    it("is manual while the server has no App Store Connect key and the device is not registered", () => {
        expect(presentedRegistration(row("pending"), false)).toEqual({
            state: "manual",
            detail: null,
            updatedAt: now,
        });
    });

    it("reports what the server knows from Apple otherwise", () => {
        expect(
            presentedRegistration(row("pending", "Apple could not be reached."), true).state,
        ).toBe("pending");
        expect(presentedRegistration(row("enabled"), false).state).toBe("enabled");
        expect(presentedRegistration(row("failed", "Quota reached."), true)).toEqual({
            state: "failed",
            detail: "Quota reached.",
            updatedAt: now,
        });
    });
});

describe("pkgStatus", () => {
    it("is ready when pkg's current build covers the device, whatever its registration", () => {
        expect(pkgStatus("manual", true)).toBe("ready");
        expect(pkgStatus("pending", true)).toBe("ready");
    });

    it("follows the registration until a build covers it", () => {
        expect(pkgStatus("pending", false)).toBe("registering");
        expect(pkgStatus("processing", false)).toBe("processing");
        expect(pkgStatus("enabled", false)).toBe("waiting-for-build");
        expect(pkgStatus("manual", false)).toBe("action-needed");
        expect(pkgStatus("failed", false)).toBe("action-needed");
    });
});
