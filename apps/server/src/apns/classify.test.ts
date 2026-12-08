import { describe, expect, it } from "vitest";

import { classifyRejection } from "./classify";

describe("classifyRejection", () => {
    it.each([
        [400, "BadDeviceToken"],
        [400, "DeviceTokenNotForTopic"],
        [410, "Unregistered"],
        [410, "ExpiredToken"],
    ])("treats %i %s as an invalid device token", (status, reason) => {
        expect(classifyRejection(status, reason)).toEqual({ outcome: "token-invalid", reason });
    });

    it.each([
        [400, "IdleTimeout"],
        [403, "ExpiredProviderToken"],
        [429, "TooManyProviderTokenUpdates"],
        [429, "TooManyRequests"],
        [500, "InternalServerError"],
        [503, "ServiceUnavailable"],
        [503, "Shutdown"],
    ])("retries %i %s", (status, reason) => {
        expect(classifyRejection(status, reason)).toEqual({ outcome: "retryable", reason });
    });

    it.each([
        [400, "BadTopic"],
        [400, "TopicDisallowed"],
        [400, "PayloadEmpty"],
        [403, "InvalidProviderToken"],
        [403, "BadEnvironmentKeyIdInToken"],
        [403, "Forbidden"],
        [404, "BadPath"],
        [413, "PayloadTooLarge"],
    ])("never retries %i %s", (status, reason) => {
        expect(classifyRejection(status, reason)).toEqual({ outcome: "permanent", reason });
    });

    it("classifies by status when APNs gives no reason", () => {
        expect(classifyRejection(410, undefined)).toEqual({
            outcome: "token-invalid",
            reason: "HTTP 410",
        });
        expect(classifyRejection(502, undefined)).toEqual({
            outcome: "retryable",
            reason: "HTTP 502",
        });
        expect(classifyRejection(400, undefined)).toEqual({
            outcome: "permanent",
            reason: "HTTP 400",
        });
    });
});
