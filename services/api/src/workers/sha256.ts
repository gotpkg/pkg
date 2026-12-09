import type { IncrementalSha256, Sha256 } from "@gotpkg/server-core";

/** SHA-256 through the Workers runtime's `crypto.DigestStream`, which never buffers its input. */
export function digestStreamSha256(): Sha256 {
    return {
        async digest(input) {
            if (input instanceof Uint8Array) {
                return new Uint8Array(await crypto.subtle.digest("SHA-256", input));
            }
            const stream = new crypto.DigestStream("SHA-256");
            await input.pipeTo(stream);
            return new Uint8Array(await stream.digest);
        },

        incremental(): IncrementalSha256 {
            const stream = new crypto.DigestStream("SHA-256");
            const writer = stream.getWriter();
            return {
                async update(chunk) {
                    await writer.write(chunk);
                },
                async digest() {
                    await writer.close();
                    return new Uint8Array(await stream.digest);
                },
            };
        },
    };
}
