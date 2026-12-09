// The APNs sender Container's lifecycle, run by its Durable Object (apns-sender.ts) through the
// Durable Object Container API: start it with the configured image, wait until the sender answers
// its health check, then forward requests to it. Kept apart from the Durable Object class so it
// runs against a fake container in unit tests.

/**
 * The one instance every delivery goes to. `durable_object` scheduling has no `max_instances`;
 * addressing a single name is what keeps the server at one sender Container.
 */
export const APNS_SENDER_INSTANCE = "apns-sender";

/** The port apps/server's APNs sender listens on (`PORT` unset). */
export const APNS_SENDER_PORT = 8080;

/** How long the Container keeps running after its last request, so a drain reuses a warm one. */
export const INACTIVITY_TIMEOUT_MS = 5 * 60_000;

/** A cold start that is not ready by then counts as a failed attempt; the outbox retries it. */
const READINESS_DEADLINE_MS = 30_000;
const PROBE_TIMEOUT_MS = 1_000;
const PROBE_INTERVAL_MS = 250;

/** The parts of `ctx.container` the sender uses. */
export interface ContainerControl {
    readonly running: boolean;
    start(options: {
        image: string;
        env: Record<string, string>;
        instance: "lite";
        enableInternet: boolean;
    }): void;
    setInactivityTimeout(durationMs: number): Promise<void>;
    getTcpPort(port: number): {
        fetch(input: string | URL | Request, init?: RequestInit): Promise<Response>;
    };
}

/** What starting the sender needs: its built image and its environment. */
export interface SenderStart {
    image: string;
    env: Record<string, string>;
}

export interface Time {
    now(): number;
    wait(ms: number): Promise<void>;
}

const realTime: Time = {
    now: () => Date.now(),
    wait: ms => {
        const { promise, resolve } = Promise.withResolvers<void>();
        setTimeout(() => resolve(), ms);
        return promise;
    },
};

export class ContainerNotReadyError extends Error {
    override name = "ContainerNotReadyError";
}

async function healthy(container: ContainerControl): Promise<boolean> {
    try {
        const response = await container
            .getTcpPort(APNS_SENDER_PORT)
            .fetch("http://container/health", { signal: AbortSignal.timeout(PROBE_TIMEOUT_MS) });
        await response.body?.cancel();
        return response.ok;
    } catch {
        return false;
    }
}

/**
 * Starts the sender when it is not running and resolves once it answers its health check.
 * Rejects with {@link ContainerNotReadyError} when the Container stops while starting or is not
 * ready by the deadline.
 */
export async function ensureSenderReady(
    container: ContainerControl,
    start: () => SenderStart | Promise<SenderStart>,
    time: Time = realTime,
): Promise<void> {
    if (!container.running) {
        const { image, env } = await start();
        // APNs is on the Internet; the sender accepts no upstream URL of its own.
        container.start({ image, env, instance: "lite", enableInternet: true });
    }
    await container.setInactivityTimeout(INACTIVITY_TIMEOUT_MS);
    const deadline = time.now() + READINESS_DEADLINE_MS;
    while (true) {
        if (!container.running) {
            throw new ContainerNotReadyError("The APNs sender stopped before it became ready.");
        }
        if (await healthy(container)) {
            return;
        }
        if (time.now() >= deadline) {
            throw new ContainerNotReadyError(
                `The APNs sender was not ready within ${READINESS_DEADLINE_MS / 1000} seconds.`,
            );
        }
        await time.wait(PROBE_INTERVAL_MS);
    }
}

/** Sends `request` to the sender's port, keeping its method, path, headers and body. */
export function forwardToSender(container: ContainerControl, request: Request): Promise<Response> {
    const url = new URL(request.url);
    url.protocol = "http:";
    url.host = "container";
    const forwarded = new Request(url, request);
    forwarded.headers.delete("host");
    return container.getTcpPort(APNS_SENDER_PORT).fetch(forwarded);
}

/**
 * The Durable Object's request handling: concurrent requests share one start and readiness check,
 * and a sender that does not become ready answers 503, which the Worker's delivery client treats
 * as nothing attempted, so the outbox retries.
 */
export function createSenderProxy(
    container: ContainerControl,
    start: () => SenderStart | Promise<SenderStart>,
    time: Time = realTime,
) {
    let ready: Promise<void> | undefined;
    return {
        async fetch(request: Request): Promise<Response> {
            ready ??= ensureSenderReady(container, start, time).finally(() => {
                ready = undefined;
            });
            try {
                await ready;
            } catch (error) {
                if (!(error instanceof ContainerNotReadyError)) {
                    throw error;
                }
                console.error(error.message);
                return new Response(`${error.message}\n`, {
                    status: 503,
                    headers: { "retry-after": "60", "content-type": "text/plain; charset=utf-8" },
                });
            }
            return forwardToSender(container, request);
        },
    };
}
