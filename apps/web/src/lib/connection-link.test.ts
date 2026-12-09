import { describe, expect, test } from "vitest";

import { connectionLink } from "./connection-link";

describe("connectionLink", () => {
    test("carries only the percent-encoded origin and the protocol version", () => {
        const link = connectionLink("https://pkg.example:8443");

        expect(link).toBe(
            "pkg-server://connect?origin=https%3A%2F%2Fpkg.example%3A8443&protocol=1",
        );
        expect(new URL(link).searchParams.get("origin")).toBe("https://pkg.example:8443");
    });
});
