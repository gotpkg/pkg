import type { WebhookRequest } from "@gotpkg/server-core";

import { drainWebhookDeliveries, webhookEventStatement } from "@gotpkg/server-core";
import { describe, expect, it } from "vitest";

import type { OpenServer } from "../index";
import type { Client, TestServer } from "../server";

import { PKG_SERVER_ORIGIN } from "../harness";
import { json } from "../server";

interface Endpoint {
    id: string;
    url: string;
    events: string[];
    description: string | null;
    enabled: boolean;
    secretPrefix: string;
    createdAt: string;
    updatedAt: string;
}

interface Issued {
    endpoint: Endpoint;
    secret: string;
}

const hook = { url: "https://hooks.example.test/pkg", events: ["reprovision.needed"] };

async function created(browser: Client, body: Record<string, unknown> = hook): Promise<Issued> {
    const response = await browser.post("/api/webhooks", body);
    expect(response.status).toBe(201);
    return json<Issued>(response);
}

async function problem(response: Response): Promise<{ status: number; code: string }> {
    const { code } = await json<{ code: string }>(response);
    return { status: response.status, code };
}

/** The receiver's check: HMAC-SHA256 of the timestamp, a period and the raw body. */
async function signatureFor(secret: string, request: WebhookRequest): Promise<string> {
    const encoder = new TextEncoder();
    const key = await crypto.subtle.importKey(
        "raw",
        encoder.encode(secret),
        { name: "HMAC", hash: "SHA-256" },
        false,
        ["sign"],
    );
    const timestamp = request.headers["Pkg-Webhook-Timestamp"];
    const mac = await crypto.subtle.sign(
        "HMAC",
        key,
        encoder.encode(`${timestamp}.${request.body}`),
    );
    return `sha256=${Array.from(new Uint8Array(mac), byte => byte.toString(16).padStart(2, "0")).join("")}`;
}

async function queueReprovision(server: TestServer, deviceId: string): Promise<void> {
    const { context } = server.harness;
    await context.persistence.atomic([
        webhookEventStatement(context, {
            key: `reprovision.needed:${deviceId}`,
            type: "reprovision.needed",
            data: { apps: [] },
        }),
    ]);
}

export function webhookCases(open: OpenServer): void {
    describe("webhooks", () => {
        it("shows an endpoint's signing secret only in the answer that creates it", async () => {
            const server = await open();
            const admin = await server.bootstrapAdministrator();

            const issued = await created(admin.browser, { ...hook, description: "Mac mini" });

            expect(issued.secret).toMatch(/^pkgw_[A-Za-z0-9_-]{43}$/);
            expect(issued.endpoint).toMatchObject({
                id: expect.any(String),
                url: hook.url,
                events: ["reprovision.needed"],
                description: "Mac mini",
                enabled: true,
                secretPrefix: issued.secret.slice(0, 12),
            });
            const listed = await admin.browser.get("/api/webhooks");
            expect(listed.status).toBe(200);
            const text = await listed.text();
            expect(JSON.parse(text)).toEqual({ items: [issued.endpoint], nextCursor: null });
            expect(text).not.toContain(issued.secret.slice(12));
        });

        it("refuses URLs and events deliveries cannot use, unknown endpoints, and more endpoints than allowed", async () => {
            const server = await open({ limits: { webhookEndpointLimit: 1 } });
            const { browser } = await server.bootstrapAdministrator();

            for (const url of ["http://hooks.example.test/pkg", "https://u:p@hooks.example.test"]) {
                expect(
                    await problem(await browser.post("/api/webhooks", { ...hook, url })),
                ).toEqual({ status: 422, code: "webhook.invalid-url" });
            }
            for (const events of [["device.enrolled", "device.enrolled"], ["webhook.test"]]) {
                expect(
                    await problem(await browser.post("/api/webhooks", { ...hook, events })),
                ).toEqual({ status: 422, code: "webhook.invalid-events" });
            }
            await created(browser, { ...hook, url: "http://[::1]:8787/hook" });
            expect(await problem(await browser.post("/api/webhooks", hook))).toEqual({
                status: 409,
                code: "webhook.limit-reached",
            });
            const notFound = { status: 404, code: "webhook.not-found" };
            expect(
                await problem(await browser.patch("/api/webhooks/whk_missing", { enabled: false })),
            ).toEqual(notFound);
            expect(await problem(await browser.delete("/api/webhooks/whk_missing"))).toEqual(
                notFound,
            );
            expect(await problem(await browser.post("/api/webhooks/whk_missing/secret"))).toEqual(
                notFound,
            );
            expect(await problem(await browser.post("/api/webhooks/whk_missing/test"))).toEqual(
                notFound,
            );
        });

        it("changes only the fields a patch names, and deletes an endpoint", async () => {
            const server = await open();
            const { browser } = await server.bootstrapAdministrator();
            const { endpoint } = await created(browser, { ...hook, description: "Mac mini" });

            const patched = await browser.patch(`/api/webhooks/${endpoint.id}`, {
                events: ["device.enabled", "reprovision.needed"],
                description: null,
                enabled: false,
            });
            expect(patched.status).toBe(200);
            expect(await json<Endpoint>(patched)).toMatchObject({
                ...endpoint,
                events: ["device.enabled", "reprovision.needed"],
                description: null,
                enabled: false,
                updatedAt: expect.any(String),
            });
            await queueReprovision(server, "dev_1");
            await drainWebhookDeliveries(server.harness.context);
            expect(server.harness.webhooks.requests).toEqual([]);

            expect((await browser.delete(`/api/webhooks/${endpoint.id}`)).status).toBe(204);
            expect(await json(await browser.get("/api/webhooks"))).toEqual({
                items: [],
                nextCursor: null,
            });
        });

        it("signs deliveries, retries of earlier ones included, with the rotated secret only", async () => {
            const server = await open();
            const { browser } = await server.bootstrapAdministrator();
            const issued = await created(browser);
            const { webhooks, context, clock } = server.harness;
            webhooks.respond = () => ({ status: 503 });
            await queueReprovision(server, "dev_1");
            await drainWebhookDeliveries(context);

            const rotation = await browser.post(`/api/webhooks/${issued.endpoint.id}/secret`);
            expect(rotation.status).toBe(200);
            const rotated = await json<Issued>(rotation);
            expect(rotated.secret).toMatch(/^pkgw_[A-Za-z0-9_-]{43}$/);
            expect(rotated.secret).not.toBe(issued.secret);
            expect(rotated.endpoint.secretPrefix).toBe(rotated.secret.slice(0, 12));
            webhooks.respond = () => ({ status: 204 });
            clock.advance(context.config.limits.webhookRetryMaxMs);
            await drainWebhookDeliveries(context);

            const [first, retry] = webhooks.requests as [WebhookRequest, WebhookRequest];
            expect(await signatureFor(issued.secret, first)).toBe(
                first.headers["Pkg-Webhook-Signature"],
            );
            expect(retry.headers["Pkg-Webhook-Id"]).toBe(first.headers["Pkg-Webhook-Id"]);
            expect(await signatureFor(rotated.secret, retry)).toBe(
                retry.headers["Pkg-Webhook-Signature"],
            );
            expect(JSON.parse(retry.body)).toMatchObject({
                id: first.headers["Pkg-Webhook-Id"],
                type: "reprovision.needed",
                origin: PKG_SERVER_ORIGIN,
                data: { apps: [] },
            });
        });

        it("sends a signed test delivery at once and reports what the endpoint answered", async () => {
            const server = await open();
            const { browser } = await server.bootstrapAdministrator();
            const issued = await created(browser);
            const { webhooks } = server.harness;

            const delivered = await browser.post(`/api/webhooks/${issued.endpoint.id}/test`);
            expect(delivered.status).toBe(200);
            expect(await json(delivered)).toEqual({ delivered: true, status: 204, error: null });
            const [request] = webhooks.requests as [WebhookRequest];
            expect(request.headers["Pkg-Webhook-Event"]).toBe("webhook.test");
            expect(JSON.parse(request.body)).toMatchObject({ type: "webhook.test", data: {} });
            expect(await signatureFor(issued.secret, request)).toBe(
                request.headers["Pkg-Webhook-Signature"],
            );

            webhooks.respond = () => ({
                status: null,
                error: "The endpoint could not be reached.",
            });
            const unreachable = await browser.post(`/api/webhooks/${issued.endpoint.id}/test`);
            expect(await json(unreachable)).toEqual({
                delivered: false,
                status: null,
                error: "The endpoint could not be reached.",
            });
            expect(webhooks.requests).toHaveLength(2);
            expect(await json(await browser.get("/api/webhooks/failures"))).toEqual({
                items: [],
                nextCursor: null,
            });
        });

        it("lists deliveries that failed for good to administrators", async () => {
            const server = await open();
            const { browser } = await server.bootstrapAdministrator();
            const { endpoint } = await created(browser);
            server.harness.webhooks.respond = () => ({ status: 410 });
            await queueReprovision(server, "dev_1");
            await drainWebhookDeliveries(server.harness.context);

            const failures = await browser.get("/api/webhooks/failures");
            expect(failures.status).toBe(200);
            expect(await json(failures)).toEqual({
                items: [
                    {
                        id: server.harness.webhooks.requests[0]?.headers["Pkg-Webhook-Id"],
                        webhookId: endpoint.id,
                        url: hook.url,
                        event: "reprovision.needed",
                        attempts: 1,
                        lastStatus: 410,
                        lastError: "The endpoint answered with status 410.",
                        createdAt: expect.any(String),
                        updatedAt: expect.any(String),
                    },
                ],
                nextCursor: null,
            });
        });

        it("refuses members who are not administrators", async () => {
            const server = await open();
            const admin = await server.bootstrapAdministrator();
            const { endpoint } = await created(admin.browser);
            const { browser } = await server.member(admin, "member@example.test");
            const path = `/api/webhooks/${endpoint.id}`;

            for (const response of [
                await browser.get("/api/webhooks"),
                await browser.post("/api/webhooks", hook),
                await browser.patch(path, { enabled: false }),
                await browser.delete(path),
                await browser.post(`${path}/secret`),
                await browser.post(`${path}/test`),
                await browser.get("/api/webhooks/failures"),
            ]) {
                expect(response.status).toBe(403);
            }
            expect(server.harness.webhooks.requests).toEqual([]);
        });
    });
}
