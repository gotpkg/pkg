import { describe, expect, it } from "vitest";

import { requestedEnrollment } from "./requested-enrollment";

const ORIGIN = "https://pkg.example.com";
const expiresAt = "2026-12-09T12:15:00.000Z";

describe("requestedEnrollment", () => {
    it("accepts this server's enrollment profile", () => {
        const request = {
            profileUrl: `${ORIGIN}/api/me/device-enrollments/enr_1/profile`,
            expiresAt,
        };
        expect(requestedEnrollment(request, ORIGIN)).toEqual(request);
    });

    it("refuses a profile anywhere else, which a planted cookie could name", () => {
        for (const profileUrl of [
            "https://evil.example/api/me/device-enrollments/enr_1/profile",
            `${ORIGIN}.evil.example/api/me/device-enrollments/enr_1/profile`,
            `${ORIGIN}/api/me/device-enrollments/enr_1/profile/../../../../dl/x`,
            `${ORIGIN}/dl/t0k3n/manifest.plist`,
            `${ORIGIN}/api/me/device-enrollments/enr_1/profile?next=https://evil.example`,
            "/api/me/device-enrollments/enr_1/profile",
            "javascript:alert(1)",
        ]) {
            expect(requestedEnrollment({ profileUrl, expiresAt }, ORIGIN), profileUrl).toBeNull();
        }
    });

    it("refuses anything that isn't an enrollment request", () => {
        expect(requestedEnrollment({ expiresAt }, ORIGIN)).toBeNull();
        expect(requestedEnrollment("a string", ORIGIN)).toBeNull();
        expect(requestedEnrollment(undefined, ORIGIN)).toBeNull();
    });
});
