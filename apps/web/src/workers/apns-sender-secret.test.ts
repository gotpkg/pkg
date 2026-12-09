import { describe, expect, test } from "vitest";

import { apnsSenderSecret } from "./apns-sender-secret";

describe("apnsSenderSecret", () => {
    test("is the hex HMAC-SHA256 of a fixed label under the server's auth secret", async () => {
        // printf 'pkg-server apns-sender v1' | openssl dgst -sha256 -hmac '<the auth secret>'
        expect(await apnsSenderSecret("an auth secret of at least 32 characters")).toBe(
            "bc4a810b4dff22d40225fd1de6626130b4739af27ef5b1b105d822d8c3e88ea7",
        );
    });
});
