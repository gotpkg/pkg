import { drainNotifications } from "@gotpkg/server-core";
import { describe, expect, it } from "vitest";

import type { OpenServer } from "../index";

import { PKG_BUNDLE_ID, PKG_SERVER_ORIGIN } from "../harness";
import { signInNative } from "../oauth";
import { publish } from "../publishing";
import { json } from "../server";

const DEVICE = "b".repeat(64);

export function notificationCases(open: OpenServer): void {
    describe("notifications", () => {
        it("queues one generic notification per subscriber with the publication, and none on repeats", async () => {
            const server = await open();
            const admin = await server.bootstrapAdministrator();
            const member = await server.member(admin, "push@example.test");
            const native = server.bearer(
                (await signInNative(server, member.browser, "ios")).accessToken,
            );
            const subscribed = await native.put("/api/clients/phone/push-subscription", {
                token: DEVICE,
                environment: "production",
                topic: PKG_BUNDLE_ID,
            });
            expect(subscribed.status).toBe(200);

            const receipt = await publish(admin.browser);
            expect(receipt.notifications).toEqual({ state: "queued", recipients: 1 });
            await drainNotifications(server.harness.context);
            const sent = server.harness.notifications.batches.flat();
            expect(sent).toHaveLength(1);
            expect(sent[0]).toMatchObject({
                token: DEVICE,
                environment: "production",
                topic: PKG_BUNDLE_ID,
                payload: {
                    pkg: {
                        origin: PKG_SERVER_ORIGIN,
                        app: receipt.app.id,
                        artifact: receipt.artifact.id,
                    },
                },
            });
            expect(JSON.stringify(sent[0]?.payload)).not.toMatch(/\/dl\/|itms-services|pkg[aurp]_/);

            const again = await publish(admin.browser);
            expect(again.outcome).toBe("existing");
            await drainNotifications(server.harness.context);
            expect(server.harness.notifications.batches.flat()).toHaveLength(1);
        });

        it("refuses subscriptions the server's APNs configuration cannot address", async () => {
            const server = await open();
            const admin = await server.bootstrapAdministrator();
            const native = server.bearer(
                (await signInNative(server, admin.browser, "ios")).accessToken,
            );
            const other = await native.put("/api/clients/phone/push-subscription", {
                token: DEVICE,
                environment: "production",
                topic: "com.example.other",
            });
            expect(other.status).toBe(422);
            expect(await other.json()).toMatchObject({ code: "push.unsupported" });

            const unconfigured = await open({
                variables: {
                    PKG_SERVER_APNS_KEY_ID: "",
                    PKG_SERVER_APNS_TEAM_ID: "",
                    PKG_SERVER_APNS_PRIVATE_KEY: "",
                },
            });
            const second = await unconfigured.bootstrapAdministrator();
            const phone = unconfigured.bearer(
                (await signInNative(unconfigured, second.browser, "ios")).accessToken,
            );
            const refused = await phone.put("/api/clients/phone/push-subscription", {
                token: DEVICE,
                environment: "production",
                topic: PKG_BUNDLE_ID,
            });
            expect(refused.status).toBe(422);
            expect((await phone.get("/api/apps")).status).toBe(200);
        });

        it("retries transient failures with bounded backoff, then gives up and reports it", async () => {
            const server = await open({
                limits: {
                    notificationMaxAttempts: 3,
                    notificationRetryBaseMs: 1000,
                    notificationRetryMaxMs: 4000,
                },
            });
            const admin = await server.bootstrapAdministrator();
            const native = server.bearer(
                (await signInNative(server, admin.browser, "ios")).accessToken,
            );
            await native.put("/api/clients/phone/push-subscription", {
                token: DEVICE,
                environment: "production",
                topic: PKG_BUNDLE_ID,
            });
            const { notifications, clock, context } = server.harness;
            notifications.respond = delivery => ({
                id: delivery.id,
                outcome: "retryable",
                reason: "ServiceUnavailable",
            });
            await publish(admin.browser);

            await drainNotifications(context);
            expect(notifications.batches.flat()).toHaveLength(1);
            await drainNotifications(context);
            expect(notifications.batches.flat()).toHaveLength(1);

            clock.advance(4000);
            await drainNotifications(context);
            expect(notifications.batches.flat()).toHaveLength(2);
            clock.advance(4000);
            await drainNotifications(context);
            expect(notifications.batches.flat()).toHaveLength(3);
            clock.advance(60_000);
            await drainNotifications(context);
            expect(notifications.batches.flat()).toHaveLength(3);

            const failures = await json<{ items: { state: string; attempts: number }[] }>(
                await admin.browser.get("/api/notifications/failures"),
            );
            expect(failures.items).toEqual([
                expect.objectContaining({ state: "failed", attempts: 3 }),
            ]);
        });

        it("removes a subscription whose token APNs reports invalid", async () => {
            const server = await open();
            const admin = await server.bootstrapAdministrator();
            const native = server.bearer(
                (await signInNative(server, admin.browser, "ios")).accessToken,
            );
            await native.put("/api/clients/phone/push-subscription", {
                token: DEVICE,
                environment: "production",
                topic: PKG_BUNDLE_ID,
            });
            server.harness.notifications.respond = delivery => ({
                id: delivery.id,
                outcome: "token-invalid",
                reason: "Unregistered",
            });
            await publish(admin.browser);
            await drainNotifications(server.harness.context);
            const failures = await json<{ items: { state: string }[] }>(
                await admin.browser.get("/api/notifications/failures"),
            );
            expect(failures.items).toEqual([
                expect.objectContaining({ state: "token-invalidated" }),
            ]);
            const next = await publish(admin.browser, { build: "2" });
            expect(next.notifications).toEqual({ state: "none", recipients: 0 });
        });

        it("reports permanent failures to administrators", async () => {
            const server = await open();
            const admin = await server.bootstrapAdministrator();
            const native = server.bearer(
                (await signInNative(server, admin.browser, "ios")).accessToken,
            );
            await native.put("/api/clients/phone/push-subscription", {
                token: DEVICE,
                environment: "development",
                topic: PKG_BUNDLE_ID,
            });
            server.harness.notifications.respond = delivery => ({
                id: delivery.id,
                outcome: "permanent",
                reason: "BadDeviceToken",
            });
            await publish(admin.browser);
            await drainNotifications(server.harness.context);
            const failures = await json<{ items: { state: string; lastError: string | null }[] }>(
                await admin.browser.get("/api/notifications/failures"),
            );
            expect(failures.items).toEqual([
                expect.objectContaining({ state: "failed", lastError: "BadDeviceToken" }),
            ]);
        });
    });
}
