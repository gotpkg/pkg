import type { ServerContext } from "../context";
import { hex } from "../encoding";
import { ServerError } from "../errors";

export interface MeasuredBody {
    /** The body, passed through while it is hashed and counted. */
    readonly stream: ReadableStream<Uint8Array>;
    /** After the stream ended: refuses a body shorter than `length` or with another digest. */
    verify(sha256: string, partNumber: number): Promise<void>;
}

/** Hashes and counts a part's body as it streams, failing once past `length` bytes. */
export function measure(
    context: ServerContext,
    body: ReadableStream<Uint8Array>,
    length: number,
): MeasuredBody {
    const hasher = context.sha256.incremental();
    let counted = 0;
    const stream = body.pipeThrough(
        new TransformStream<Uint8Array, Uint8Array>({
            async transform(chunk, controller) {
                counted += chunk.length;
                if (counted > length) {
                    controller.error(
                        new ServerError(
                            "upload.part-length-mismatch",
                            "The part is longer than its Content-Length.",
                        ),
                    );
                    return;
                }
                await hasher.update(chunk);
                controller.enqueue(chunk);
            },
        }),
    );
    return {
        stream,
        async verify(sha256, partNumber) {
            if (counted !== length) {
                throw new ServerError(
                    "upload.part-length-mismatch",
                    `Part ${partNumber} must have exactly ${length} bytes.`,
                );
            }
            if (hex(await hasher.digest()) !== sha256) {
                throw new ServerError(
                    "upload.part-digest-mismatch",
                    `Part ${partNumber} does not match its Content-Digest.`,
                );
            }
        },
    };
}
