import { createHash, randomBytes } from "node:crypto";

import type { Clock, RandomSource, Sha256 } from "@gotpkg/server-core";

export const systemClock: Clock = { now: () => new Date() };

export const nodeRandom: RandomSource = { bytes: length => new Uint8Array(randomBytes(length)) };

/** SHA-256 through Node's hash, which consumes a stream chunk by chunk. */
export const nodeSha256: Sha256 = {
    async digest(input) {
        const hash = createHash("sha256");
        if (input instanceof Uint8Array) return new Uint8Array(hash.update(input).digest());
        for await (const chunk of input) hash.update(chunk);
        return new Uint8Array(hash.digest());
    },
    incremental() {
        const hash = createHash("sha256");
        return {
            async update(chunk) {
                hash.update(chunk);
            },
            async digest() {
                return new Uint8Array(hash.digest());
            },
        };
    },
};
