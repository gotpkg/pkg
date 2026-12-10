import type { WebhookRequest } from "@gotpkg/server-core";

import { describe, expect, it } from "vitest";

import { fetchWebhookTransport } from "./transport";

const request: WebhookRequest = {
    url: "https://hooks.example.com/pkg",
    headers: { "Content-Type": "application/json", "Pkg-Webhook-Id": "whd_1" },
    body: '{"id":"whd_1"}',
    timeoutMs: 1000,
};

/** A `fetch` that records each call and answers with `answer`. */
function stubFetch(answer: (init: RequestInit) => Promise<Response>) {
    const calls: { url: string; init: RequestInit }[] = [];
    const fetcher = (async (url: string, init: RequestInit) => {
        calls.push({ url, init });
        return answer(init);
    }) as typeof fetch;
    return { fetcher, calls };
}

describe("fetchWebhookTransport", () => {
    it("posts the request as given and passes the endpoint's status through", async () => {
        const { fetcher, calls } = stubFetch(async () => new Response("teapot", { status: 418 }));

        expect(await fetchWebhookTransport(fetcher).post(request)).toEqual({ status: 418 });
        expect(calls).toEqual([
            {
                url: request.url,
                init: expect.objectContaining({
                    method: "POST",
                    headers: request.headers,
                    body: request.body,
                }),
            },
        ]);
    });

    it("reports a redirect as the endpoint's answer instead of following it", async () => {
        const { fetcher, calls } = stubFetch(async init =>
            init.redirect === "manual"
                ? new Response(null, {
                      status: 302,
                      headers: { Location: "https://elsewhere.test" },
                  })
                : new Response(null, { status: 200 }),
        );

        expect(await fetchWebhookTransport(fetcher).post(request)).toEqual({ status: 302 });
        expect(calls).toHaveLength(1);
    });

    it("gives up when the endpoint does not answer in time", async () => {
        const { fetcher } = stubFetch(init => {
            const { promise, reject } = Promise.withResolvers<Response>();
            init.signal?.addEventListener("abort", () => reject(init.signal?.reason));
            return promise;
        });

        expect(await fetchWebhookTransport(fetcher).post({ ...request, timeoutMs: 20 })).toEqual({
            status: null,
            error: "The endpoint did not answer within 0.02 seconds.",
        });
    });

    it("reports an unreachable endpoint without the network error's details", async () => {
        const { fetcher } = stubFetch(async () => {
            throw new TypeError("connect ECONNREFUSED 10.0.0.7:443");
        });

        const response = await fetchWebhookTransport(fetcher).post(request);

        expect(response).toEqual({ status: null, error: "The endpoint could not be reached." });
    });
});
