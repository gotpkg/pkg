import { describe, expect, test } from "vitest";

import { connectionLink } from "./connection-link";

describe("connectionLink", () => {
    test("carries only the percent-encoded origin and the protocol version", () => {
        const link = connectionLink("https://store.example:8443");

        expect(link).toBe(
            "pkg-store://connect?origin=https%3A%2F%2Fstore.example%3A8443&protocol=1",
        );
        expect(new URL(link).searchParams.get("origin")).toBe("https://store.example:8443");
    });
});
