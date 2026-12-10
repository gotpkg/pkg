import { describe, expect, it } from "vitest";

import { ServerError } from "../errors";
import { webhookEvents, webhookUrl } from "./validation";

function refusal(run: () => unknown): string | null {
    try {
        run();
        return null;
    } catch (error) {
        if (error instanceof ServerError) return error.code;
        throw error;
    }
}

describe("webhookUrl", () => {
    it.each([
        "https://hooks.example.com/pkg",
        "https://203.0.113.9:8443/hook?source=pkg",
        "http://localhost:8787/",
        "http://127.0.0.1:8787/hook",
        "http://[::1]:8787/hook",
        `https://example.com/${"a".repeat(2048 - "https://example.com/".length)}`,
    ])("accepts %s", url => {
        expect(webhookUrl(url)).toBe(url);
    });

    it.each([
        "http://hooks.example.com/pkg",
        "http://192.168.1.10/hook",
        "ftp://example.com/hook",
        "https://user:pass@example.com/hook",
        "https://user@example.com/hook",
        "not a url",
        "/relative/hook",
        "",
        `https://example.com/${"a".repeat(2049 - "https://example.com/".length)}`,
    ])("refuses %s", url => {
        expect(refusal(() => webhookUrl(url))).toBe("webhook.invalid-url");
    });
});

describe("webhookEvents", () => {
    it("accepts a non-empty set of known event types", () => {
        expect(webhookEvents(["reprovision.needed", "device.enrolled", "device.enabled"])).toEqual([
            "reprovision.needed",
            "device.enrolled",
            "device.enabled",
        ]);
    });

    it.each([
        [[]],
        [["device.enrolled", "device.enrolled"]],
        [["webhook.test"]],
        [["build.published"]],
    ])("refuses %j", events => {
        expect(refusal(() => webhookEvents(events))).toBe("webhook.invalid-events");
    });
});
