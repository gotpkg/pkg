import { describe, expect, it } from "vitest";

import {
    deviceStatus,
    enrollmentOutcome,
    recordDeviceRefusal,
    registrationStateLabel,
} from "./devices";

describe("enrollmentOutcome", () => {
    it("says nothing without an enrollment outcome in the address", () => {
        expect(enrollmentOutcome(null, "home")).toBeNull();
        expect(enrollmentOutcome("", "home")).toBeNull();
    });

    it("confirms a received device and points at its status", () => {
        expect(enrollmentOutcome("received", "home")).toEqual({
            tone: "success",
            message: "Your device was received. Its status is below.",
        });
    });

    it("explains each refusal and what to do next", () => {
        expect(enrollmentOutcome("expired", "home")?.message).toMatch(/expired.*Start again/);
        expect(enrollmentOutcome("used", "home")?.message).toMatch(/already completed/);
        expect(enrollmentOutcome("unknown", "home")?.message).toMatch(/Start again/);
        expect(enrollmentOutcome("taken", "home")?.message).toMatch(/another member/);
        expect(enrollmentOutcome("unsupported", "home")?.message).toBe(
            "Only an iPhone, iPad or iPod touch can be enrolled.",
        );
        for (const value of ["expired", "used", "unknown", "taken", "unsupported"]) {
            expect(enrollmentOutcome(value, "home")?.tone, value).toBe("danger");
        }
    });

    it("sends a member at the limit to remove a device where they can", () => {
        expect(enrollmentOutcome("limit-reached", "home")?.message).toContain(
            "under Devices in your account settings",
        );
        expect(enrollmentOutcome("limit-reached", "devices")?.message).toContain(
            "Remove one below",
        );
    });

    it("still says the device wasn't enrolled for an outcome this page doesn't know", () => {
        for (const value of ["on-fire", "valueOf", "toString", "constructor", "__proto__"]) {
            expect(enrollmentOutcome(value, "devices")).toEqual({
                tone: "danger",
                message: "Your device wasn’t enrolled. Start again.",
            });
        }
    });
});

describe("deviceStatus", () => {
    it("words each status for pkg as members read it", () => {
        expect(deviceStatus("ready").label).toBe("Ready");
        expect(deviceStatus("processing").description).toContain("24 to 72 hours");
        expect(deviceStatus("waiting-for-build").description).toContain("email");
        expect(deviceStatus("action-needed").description).toContain(
            "the server’s operator needs to finish registering it",
        );
        expect(deviceStatus("registering").description).toContain("registered with Apple");
    });

    it("never calls a status it doesn't know ready", () => {
        const status = deviceStatus("teleporting");
        expect(status.label).toBe("teleporting");
        expect(status.description).not.toMatch(/ready|includes/i);
    });
});

describe("registrationStateLabel", () => {
    it("names Apple's registration states and keeps unknown ones", () => {
        expect(registrationStateLabel("failed")).toBe("Registration failed");
        expect(registrationStateLabel("manual")).toBe("Manual registration");
        expect(registrationStateLabel("quantum")).toBe("quantum");
    });
});

describe("recordDeviceRefusal", () => {
    it("ties member refusals to the email address", () => {
        expect(recordDeviceRefusal({ code: "member.not-found", status: 404 }).field).toBe("email");
        expect(recordDeviceRefusal({ code: "member.inactive", status: 403 }).field).toBe("email");
    });

    it("ties device refusals to the UDID, naming the accepted forms", () => {
        const invalid = recordDeviceRefusal({ code: "device.invalid-identifier", status: 422 });
        expect(invalid.field).toBe("udid");
        expect(invalid.message).toContain("40 hexadecimal digits");
        expect(recordDeviceRefusal({ code: "device.taken", status: 409 })).toMatchObject({
            field: "udid",
            message: expect.stringContaining("another member"),
        });
    });

    it("names the accepted forms for a UDID the API's schema refused", () => {
        const malformed = {
            code: "request.malformed",
            detail: "The request body does not match the API.",
            issues: [{ path: ["udid"], message: "Too small" }],
        };
        expect(recordDeviceRefusal(malformed)).toEqual({
            field: "udid",
            message: recordDeviceRefusal({ code: "device.invalid-identifier" }).message,
        });
    });

    it("passes any other refusal on as the API words it", () => {
        expect(
            recordDeviceRefusal({
                code: "request.malformed",
                detail: "email: Invalid email",
                issues: [{ path: ["email"], message: "Invalid email" }],
            }),
        ).toEqual({ field: null, message: "email: Invalid email" });
    });
});
