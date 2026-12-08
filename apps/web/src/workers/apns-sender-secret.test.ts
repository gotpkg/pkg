import { describe, expect, test } from "vitest";

import { apnsSenderSecret } from "./apns-sender-secret";

describe("apnsSenderSecret", () => {
    test("is the hex HMAC-SHA256 of a fixed label under the store's auth secret", async () => {
        // printf 'pkg-store apns-sender v1' | openssl dgst -sha256 -hmac '<the auth secret>'
        expect(await apnsSenderSecret("an auth secret of at least 32 characters")).toBe(
            "d62979480c312d6332d775967cda6f5fb23e611a6d5172b8869c2b390e3b550e",
        );
    });
});
