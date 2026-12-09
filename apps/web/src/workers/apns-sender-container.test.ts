import { describe, expect, test } from "vitest";

import {
    APNS_SENDER_PORT,
    type ContainerControl,
    ContainerNotReadyError,
    createSenderProxy,
    ensureSenderReady,
    forwardToSender,
    INACTIVITY_TIMEOUT_MS,
    type SenderStart,
} from "./apns-sender-container";

const START: SenderStart = {
    image: "registry.cloudflare.com/account/pkg-server-apnssender@sha256:abc",
    env: { PKG_SERVER_PKG_BUNDLE_ID: "com.example.pkg" },
};

/**
 * A container that answers its health check from the `healthAfter`th probe on (never when
 * undefined), records what the code asked of it, and stops running when told to.
 */
function fakeContainer({
    running = false,
    healthAfter = 1,
    crashOnStart = false,
}: { running?: boolean; healthAfter?: number; crashOnStart?: boolean } = {}) {
    const calls = {
        starts: [] as unknown[],
        inactivity: [] as number[],
        probes: 0,
        forwarded: [] as Request[],
    };
    let isRunning = running;
    const container: ContainerControl = {
        get running() {
            return isRunning;
        },
        start(options) {
            calls.starts.push(options);
            isRunning = !crashOnStart;
        },
        async setInactivityTimeout(ms) {
            calls.inactivity.push(Number(ms));
        },
        getTcpPort(port) {
            expect(port).toBe(APNS_SENDER_PORT);
            return {
                async fetch(input: string | URL | Request, init?: RequestInit) {
                    const request = new Request(input, init);
                    if (new URL(request.url).pathname === "/health") {
                        calls.probes += 1;
                        if (healthAfter !== 0 && calls.probes >= healthAfter) {
                            return new Response("ok");
                        }
                        throw new Error("connection refused");
                    }
                    calls.forwarded.push(request);
                    return Response.json({ results: [] });
                },
            };
        },
    };
    return { container, calls };
}

/** A clock that only moves when the code waits, so a deadline is reached without real time. */
function fakeTime() {
    let now = 0;
    return {
        now: () => now,
        wait: async (ms: number) => {
            now += ms;
        },
    };
}

describe("ensureSenderReady", () => {
    test("starts a stopped container with the image, environment and Internet access", async () => {
        const { container, calls } = fakeContainer();

        await ensureSenderReady(container, () => START, fakeTime());

        expect(calls.starts).toEqual([
            { image: START.image, env: START.env, instance: "lite", enableInternet: true },
        ]);
        expect(calls.inactivity).toEqual([INACTIVITY_TIMEOUT_MS]);
    });

    test("does not start a container that is already running, but still checks it", async () => {
        const { container, calls } = fakeContainer({ running: true });

        await ensureSenderReady(container, () => START, fakeTime());

        expect(calls.starts).toEqual([]);
        expect(calls.probes).toBe(1);
    });

    test("polls the health check until the sender answers", async () => {
        const { container, calls } = fakeContainer({ healthAfter: 5 });

        await ensureSenderReady(container, () => START, fakeTime());

        expect(calls.probes).toBe(5);
    });

    test("gives up at the deadline instead of waiting forever", async () => {
        const { container, calls } = fakeContainer({ healthAfter: 0 });
        const time = fakeTime();

        await expect(ensureSenderReady(container, () => START, time)).rejects.toThrow(
            ContainerNotReadyError,
        );
        expect(time.now()).toBeGreaterThanOrEqual(30_000);
        expect(time.now()).toBeLessThan(31_000);
        expect(calls.probes).toBeGreaterThan(1);
    });

    test("fails at once when the container stops while starting", async () => {
        const { container, calls } = fakeContainer({ healthAfter: 0, crashOnStart: true });

        await expect(ensureSenderReady(container, () => START, fakeTime())).rejects.toThrow(
            /stopped before it became ready/,
        );
        expect(calls.probes).toBe(0);
    });
});

describe("forwardToSender", () => {
    test("sends the delivery request to the sender's port unchanged but for its address", async () => {
        const { container, calls } = fakeContainer({ running: true });
        const body = JSON.stringify({ deliveries: [] });

        const response = await forwardToSender(
            container,
            new Request("http://apns-sender/v1/deliveries", {
                method: "POST",
                headers: { authorization: "Bearer secret", "content-type": "application/json" },
                body,
            }),
        );

        expect(response.status).toBe(200);
        const [forwarded] = calls.forwarded;
        expect(forwarded!.method).toBe("POST");
        expect(new URL(forwarded!.url).pathname).toBe("/v1/deliveries");
        expect(forwarded!.headers.get("authorization")).toBe("Bearer secret");
        expect(await forwarded!.text()).toBe(body);
    });
});

describe("createSenderProxy", () => {
    const delivery = () =>
        new Request("http://apns-sender/v1/deliveries", { method: "POST", body: "{}" });

    test("concurrent requests share one start and readiness check", async () => {
        const { container, calls } = fakeContainer({ healthAfter: 3 });
        const proxy = createSenderProxy(container, () => START, fakeTime());

        const responses = await Promise.all([proxy.fetch(delivery()), proxy.fetch(delivery())]);

        expect(responses.map(response => response.status)).toEqual([200, 200]);
        expect(calls.starts).toHaveLength(1);
        expect(calls.probes).toBe(3);
        expect(calls.forwarded).toHaveLength(2);
    });

    test("a sender that never becomes ready is a transient 503, and the next request retries", async () => {
        const { container, calls } = fakeContainer({ healthAfter: 0 });
        const proxy = createSenderProxy(container, () => START, fakeTime());

        const first = await proxy.fetch(delivery());
        expect(first.status).toBe(503);
        expect(first.headers.get("retry-after")).toBe("60");
        expect(calls.forwarded).toHaveLength(0);

        const probesAfterFirst = calls.probes;
        expect((await proxy.fetch(delivery())).status).toBe(503);
        expect(calls.probes).toBeGreaterThan(probesAfterFirst);
    });
});
