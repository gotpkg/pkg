import { describe, expect, it } from "vitest";

import { testDeliveryOutcome, WEBHOOK_EVENTS, webhookRefusal } from "./webhooks";

describe("WEBHOOK_EVENTS", () => {
    it("offers every event the server sends", () => {
        expect(WEBHOOK_EVENTS.map(event => event.type)).toEqual([
            "device.enrolled",
            "device.enabled",
            "reprovision.needed",
        ]);
    });
});

describe("webhookRefusal", () => {
    it("ties a refused URL to the URL field, naming what is accepted", () => {
        const refusal = webhookRefusal({ code: "webhook.invalid-url", status: 422 });
        expect(refusal.field).toBe("url");
        expect(refusal.message).toContain("https:");
        expect(refusal.message).toContain("localhost");
    });

    it("ties refused events to the events, including none chosen", () => {
        expect(webhookRefusal({ code: "webhook.invalid-events", status: 422 }).field).toBe(
            "events",
        );
        const none = {
            code: "request.malformed",
            detail: "The request body does not match the API.",
            issues: [{ path: ["events"], message: "Too small" }],
        };
        expect(webhookRefusal(none)).toEqual({
            field: "events",
            message: "Choose at least one of the events listed.",
        });
    });

    it("says the server holds as many endpoints as it allows", () => {
        expect(webhookRefusal({ code: "webhook.limit-reached", status: 409 })).toEqual({
            field: null,
            message: expect.stringContaining("Delete one"),
        });
    });

    it("passes any other refusal on as the API words it", () => {
        expect(webhookRefusal({ detail: "Nope." })).toEqual({ field: null, message: "Nope." });
    });
});

describe("testDeliveryOutcome", () => {
    it("reports a delivery the endpoint accepted, with its status", () => {
        expect(testDeliveryOutcome({ delivered: true, status: 204, error: null })).toEqual({
            tone: "success",
            message: "The test was delivered. The endpoint answered 204.",
        });
    });

    it("reports what the endpoint answered when it refused the delivery", () => {
        expect(testDeliveryOutcome({ delivered: false, status: 500, error: "HTTP 500" })).toEqual({
            tone: "danger",
            message: "The test wasn’t delivered. The endpoint answered 500.",
        });
    });

    it("reports why no answer arrived", () => {
        expect(
            testDeliveryOutcome({
                delivered: false,
                status: null,
                error: "The endpoint could not be reached.",
            }).message,
        ).toBe("The test wasn’t delivered. The endpoint could not be reached.");
        expect(
            testDeliveryOutcome({ delivered: false, status: null, error: "Timed out" }).message,
        ).toBe("The test wasn’t delivered. Timed out.");
        expect(testDeliveryOutcome({ delivered: false, status: null, error: null }).message).toBe(
            "The test wasn’t delivered. No answer arrived.",
        );
    });
});
