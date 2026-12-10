import { describe, expect, it } from "vitest";

import { cryptoRandom } from "../testing/adapters";
import { issueWebhookSecret, openWebhookSecret } from "./secrets";

const authSecret = "a".repeat(32);

describe("webhook secrets", () => {
    it("issues a pkgw_ secret kept only as ciphertext that opens to the same secret", async () => {
        const issued = await issueWebhookSecret(authSecret, cryptoRandom, "whk_1");

        expect(issued.secret).toMatch(/^pkgw_[A-Za-z0-9_-]{43}$/);
        expect(issued.secretPrefix).toBe(issued.secret.slice(0, 12));
        expect(issued.secretCiphertext).not.toContain(issued.secret.slice(5));
        expect(await openWebhookSecret(authSecret, "whk_1", issued.secretCiphertext)).toBe(
            issued.secret,
        );
    });

    it("cannot be opened under another auth secret or for another endpoint", async () => {
        const issued = await issueWebhookSecret(authSecret, cryptoRandom, "whk_1");

        await expect(
            openWebhookSecret("b".repeat(32), "whk_1", issued.secretCiphertext),
        ).rejects.toMatchObject({ name: "OperationError" });
        await expect(
            openWebhookSecret(authSecret, "whk_2", issued.secretCiphertext),
        ).rejects.toMatchObject({ name: "OperationError" });
    });
});
