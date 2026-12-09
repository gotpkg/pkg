import http2 from "node:http2";

import { classifyRejection } from "./classify";
import type { ApnsVerdict } from "./types";

// Apple's error bodies are a few dozen bytes; anything larger is not one of them.
const MAX_ERROR_BODY = 4096;

export interface NotificationRequest {
    deviceToken: string;
    headers: http2.OutgoingHttpHeaders;
    payload: string;
    timeoutMs: number;
}

/** POSTs one notification on `session` and classifies the answer; never rejects. */
export function postNotification(
    session: http2.ClientHttp2Session,
    request: NotificationRequest,
): Promise<ApnsVerdict> {
    const { promise, resolve } = Promise.withResolvers<ApnsVerdict>();
    let stream: http2.ClientHttp2Stream;
    try {
        stream = session.request({
            ":method": "POST",
            ":path": `/3/device/${request.deviceToken}`,
            ...request.headers,
        });
    } catch (error) {
        return Promise.resolve(connectionError(error));
    }

    let status = 0;
    const body: Buffer[] = [];
    let bodySize = 0;

    stream.setTimeout(request.timeoutMs, () => {
        resolve({ outcome: "retryable", reason: "Timeout" });
        stream.close(http2.constants.NGHTTP2_CANCEL);
    });
    stream.on("response", headers => {
        status = Number(headers[":status"]);
    });
    stream.on("data", (chunk: Buffer) => {
        bodySize += chunk.length;
        if (bodySize <= MAX_ERROR_BODY) body.push(chunk);
    });
    stream.on("end", () => {
        if (status === 200) resolve({ outcome: "accepted" });
        else resolve(classifyRejection(status, readReason(Buffer.concat(body))));
    });
    stream.on("error", error => resolve(connectionError(error)));
    stream.on("close", () => resolve(connectionError(undefined)));
    stream.end(request.payload);
    return promise;
}

function readReason(body: Buffer): string | undefined {
    try {
        const parsed: unknown = JSON.parse(body.toString("utf8"));
        if (typeof parsed === "object" && parsed !== null && "reason" in parsed) {
            return typeof parsed.reason === "string" ? parsed.reason : undefined;
        }
    } catch {
        // Not Apple's JSON error body; classify by status alone.
    }
    return undefined;
}

function connectionError(error: unknown): ApnsVerdict {
    const code = error instanceof Error && "code" in error ? ` (${String(error.code)})` : "";
    return { outcome: "retryable", reason: `ConnectionError${code}` };
}
