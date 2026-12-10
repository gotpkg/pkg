import type { WebhookTransport } from "@gotpkg/server-core";

/** Posts webhook deliveries with `fetch`, the same on Workers and Node. */
export function fetchWebhookTransport(fetcher: typeof fetch = fetch): WebhookTransport {
    return {
        async post({ url, headers, body, timeoutMs }) {
            try {
                const response = await fetcher(url, {
                    method: "POST",
                    headers,
                    body,
                    redirect: "manual",
                    signal: AbortSignal.timeout(timeoutMs),
                });
                await response.body?.cancel();
                return { status: response.status };
            } catch (error) {
                const timedOut = error instanceof Error && error.name === "TimeoutError";
                return {
                    status: null,
                    error: timedOut
                        ? `The endpoint did not answer within ${timeoutMs / 1000} seconds.`
                        : "The endpoint could not be reached.",
                };
            }
        },
    };
}
