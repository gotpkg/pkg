import type { NotificationDelivery, PushDelivery } from "@gotpkg/store-core";
import { describe, expect, it } from "vitest";

import { createContainerNotificationDelivery } from "./container-client";
import { createContainerHandler } from "./container-handler";

const SECRET = "s".repeat(40);

const delivery: PushDelivery = {
    id: "delivery-1",
    token: "ab".repeat(32),
    environment: "development",
    topic: "dev.gotpkg.store",
    payload: {
        aps: { alert: { title: "New build available", body: "Open pkg." }, sound: "default" },
        pkg: { origin: "https://store.example", app: "app_01", artifact: "art_02" },
    },
};

function recordingSender(): NotificationDelivery & { received: PushDelivery[][] } {
    const received: PushDelivery[][] = [];
    return {
        received,
        async send(deliveries) {
            received.push([...deliveries]);
            return deliveries.map(({ id }) => ({ id, outcome: "accepted" as const }));
        },
    };
}

function post(body: unknown, init: { secret?: string; contentType?: string } = {}): Request {
    const headers = new Headers({ "content-type": init.contentType ?? "application/json" });
    if (init.secret !== undefined) headers.set("authorization", `Bearer ${init.secret}`);
    return new Request("http://container/v1/deliveries", {
        method: "POST",
        headers,
        body: typeof body === "string" ? body : JSON.stringify(body),
    });
}

describe("createContainerHandler", () => {
    it("sends the deliveries and answers one result per delivery", async () => {
        const sender = recordingSender();
        const handler = createContainerHandler({ sender, secret: SECRET });

        const response = await handler(post({ deliveries: [delivery] }, { secret: SECRET }));

        expect(response.status).toBe(200);
        expect(await response.json()).toEqual({
            results: [{ id: "delivery-1", outcome: "accepted" }],
        });
        expect(sender.received).toEqual([[delivery]]);
    });

    it.each([undefined, "", "wrong", `${SECRET}x`])(
        "refuses the shared secret %j without sending",
        async secret => {
            const sender = recordingSender();
            const handler = createContainerHandler({ sender, secret: SECRET });

            const response = await handler(post({ deliveries: [delivery] }, { secret }));

            expect(response.status).toBe(401);
            expect(sender.received).toHaveLength(0);
        },
    );

    it.each([
        ["an upstream URL", { deliveries: [delivery], endpoint: "https://evil.example" }],
        ["an unknown delivery field", { deliveries: [{ ...delivery, url: "https://x" }] }],
        [
            "a payload beyond the generic alert",
            { deliveries: [{ ...delivery, payload: { ...delivery.payload, grant: "x" } }] },
        ],
        [
            "a non-https origin",
            {
                deliveries: [
                    {
                        ...delivery,
                        payload: {
                            ...delivery.payload,
                            pkg: { ...delivery.payload.pkg, origin: "http://x" },
                        },
                    },
                ],
            },
        ],
        ["no deliveries", { deliveries: [] }],
        ["malformed JSON", "{"],
    ])("refuses a body with %s", async (_, body) => {
        const sender = recordingSender();
        const handler = createContainerHandler({ sender, secret: SECRET });

        const response = await handler(post(body, { secret: SECRET }));

        expect(response.status).toBe(400);
        expect(response.headers.get("content-type")).toBe("application/problem+json");
        expect(sender.received).toHaveLength(0);
    });

    it("refuses a body that is not JSON", async () => {
        const handler = createContainerHandler({ sender: recordingSender(), secret: SECRET });
        const response = await handler(post("x", { secret: SECRET, contentType: "text/plain" }));

        expect(response.status).toBe(415);
    });

    it("stops reading a body larger than the limit", async () => {
        const handler = createContainerHandler({ sender: recordingSender(), secret: SECRET });
        const response = await handler(post(" ".repeat(256 * 1024 + 1), { secret: SECRET }));

        expect(response.status).toBe(413);
    });

    it("answers health checks without credentials and nothing else", async () => {
        const handler = createContainerHandler({ sender: recordingSender(), secret: SECRET });

        expect((await handler(new Request("http://container/health"))).status).toBe(200);
        expect((await handler(new Request("http://container/v1/other"))).status).toBe(404);
        expect((await handler(new Request("http://container/v1/deliveries"))).status).toBe(405);
    });
});

describe("createContainerNotificationDelivery", () => {
    it("reaches the sender through the container's handler", async () => {
        const sender = recordingSender();
        const handler = createContainerHandler({ sender, secret: SECRET });
        const delivery_ = createContainerNotificationDelivery({ fetch: handler, secret: SECRET });

        expect(await delivery_.send([delivery])).toEqual([
            { id: "delivery-1", outcome: "accepted" },
        ]);
        expect(sender.received).toEqual([[delivery]]);
    });

    it("rejects, attempting nothing, when the container refuses the request", async () => {
        const handler = createContainerHandler({ sender: recordingSender(), secret: SECRET });
        const client = createContainerNotificationDelivery({ fetch: handler, secret: "other" });

        await expect(client.send([delivery])).rejects.toThrow(/401/);
    });

    it("sends nothing for an empty batch", async () => {
        const client = createContainerNotificationDelivery({
            fetch: () => Promise.reject(new Error("unexpected request")),
            secret: SECRET,
        });

        expect(await client.send([])).toEqual([]);
    });
});
