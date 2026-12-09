import { randomUUID } from "node:crypto";

import { describe, expect, inject, it } from "vitest";

import { readAll } from "../testing/bounded-streams";
import { describeArtifactStorage } from "./artifact-storage-cases";
import { s3Storage } from "./s3";

const settings = inject("s3");

describeArtifactStorage("S3", async () => s3Storage(settings));

describe("S3 artifact storage", () => {
    it("reports S3's refusal without the credentials", async () => {
        const storage = s3Storage({ ...settings, secretAccessKey: "wrong-secret-value" });
        const attempt = storage.put(`profile/${randomUUID()}.png`, new Uint8Array(1));

        await expect(attempt).rejects.toThrow(/403|SignatureDoesNotMatch/);
        await expect(attempt).rejects.not.toThrow(/wrong-secret-value/);
    });

    it("keeps keys with several path segments distinct", async () => {
        const storage = s3Storage(settings);
        const prefix = randomUUID();
        await storage.put(`${prefix}/a/b.png`, new Uint8Array([1]));
        await storage.put(`${prefix}/a-b.png`, new Uint8Array([2]));

        expect(await readAll((await storage.get(`${prefix}/a/b.png`))!)).toEqual(
            new Uint8Array([1]),
        );
        expect(await readAll((await storage.get(`${prefix}/a-b.png`))!)).toEqual(
            new Uint8Array([2]),
        );
    });
});
