import { describe, expect, test } from "vitest";

import { totpSetupKey } from "./totp";

describe("totpSetupKey", () => {
    test("reads the secret from an otpauth URI and groups it for typing", () => {
        expect(
            totpSetupKey(
                "otpauth://totp/Store:me%40example.com?secret=JBSWY3DPEHPK3PXPJBSW&issuer=Store",
            ),
        ).toBe("JBSW Y3DP EHPK 3PXP JBSW");
    });

    test("is undefined for anything else", () => {
        expect(totpSetupKey("https://example.com/?secret=ABC")).toBeUndefined();
        expect(totpSetupKey("otpauth://totp/x")).toBeUndefined();
    });
});
