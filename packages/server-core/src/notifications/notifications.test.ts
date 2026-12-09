import fc from "fast-check";
import { describe, expect, it } from "vitest";

import { testContext, type TestContext } from "../../test/context";
import { seedMember } from "../../test/members";
import { asPublisher, publishFixture } from "../../test/publishing";
import { deleteClient, deletePushSubscription, putPushSubscription } from "../clients/clients";
import { notificationOutbox, pushSubscriptions } from "../db/delivery";
import { authenticateUpdateCredential, issueUpdateCredential } from "../updates/credentials";
import { retryDelayMs } from "./backoff";
import { drainNotifications } from "./drain";
import { listNotificationFailures } from "./failures";

const token = "ab".repeat(32);
const minute = 60 * 1000;
const contentKeyBytes = new Uint8Array(32).map((_, index) => index + 1);
const contentKey = btoa(String.fromCharCode(...contentKeyBytes));

/** Opens `sealed` as pkg's notification service extension does. */
async function openSealed(sealed: string, additionalData: string, key = contentKeyBytes) {
    const bytes = Uint8Array.from(atob(sealed), character => character.charCodeAt(0));
    const cryptoKey = await crypto.subtle.importKey("raw", key, "AES-GCM", false, ["decrypt"]);
    const plaintext = await crypto.subtle.decrypt(
        {
            name: "AES-GCM",
            iv: bytes.slice(0, 12),
            additionalData: new TextEncoder().encode(additionalData),
        },
        cryptoKey,
        bytes.slice(12),
    );
    return JSON.parse(new TextDecoder().decode(plaintext)) as unknown;
}

async function subscribed(limits = {}) {
    const context = await testContext({
        uploadPartBytes: 4096,
        notificationRetryBaseMs: minute,
        notificationMaxAttempts: 3,
        ...limits,
    });
    const admin = await seedMember(context, "admin@example.com", "administrator");
    const member = await seedMember(context, "member@example.com");
    await putPushSubscription(context, member.memberId, "client-1", {
        token,
        environment: "production",
        topic: "dev.gotpkg.pkg",
    });
    const receipt = await publishFixture(context, asPublisher(admin));
    return { context, admin, member, receipt };
}

const outbox = (context: TestContext) => context.persistence.db.select().from(notificationOutbox);

describe("retryDelayMs", () => {
    it("always waits between the base and the cap, longer with each attempt, and at least as asked", () => {
        fc.assert(
            fc.property(
                fc.integer({ min: 1, max: 60 }),
                fc.option(fc.nat({ max: 10_000 })),
                (attempts, retryAfter) => {
                    const delay = retryDelayMs(attempts, 1000, 3_600_000, retryAfter ?? undefined);
                    expect(delay).toBeGreaterThanOrEqual(1000);
                    expect(delay).toBeLessThanOrEqual(3_600_000);
                    expect(delay).toBeGreaterThanOrEqual(
                        Math.min(3_600_000, (retryAfter ?? 0) * 1000),
                    );
                    expect(retryDelayMs(attempts + 1, 1000, 3_600_000)).toBeGreaterThanOrEqual(
                        retryDelayMs(attempts, 1000, 3_600_000),
                    );
                },
            ),
        );
    });
});

describe("putPushSubscription", () => {
    it("accepts only the pkg app's topic on a server with APNs credentials", async () => {
        const { context, member } = await subscribed();
        await expect(
            putPushSubscription(context, member.memberId, "c", {
                token,
                environment: "production",
                topic: "com.example.other",
            }),
        ).rejects.toMatchObject({ code: "push.unsupported" });
        await expect(
            putPushSubscription(context, member.memberId, "c", {
                token: "xyz",
                environment: "production",
                topic: "dev.gotpkg.pkg",
            }),
        ).rejects.toMatchObject({ code: "push.invalid-token" });
        const withoutApns = await testContext(
            {},
            {
                PKG_SERVER_APNS_KEY_ID: "",
                PKG_SERVER_APNS_TEAM_ID: "",
                PKG_SERVER_APNS_PRIVATE_KEY: "",
            },
        );
        const other = await seedMember(withoutApns, "x@example.com");
        await expect(
            putPushSubscription(withoutApns, other.memberId, "c", {
                token,
                environment: "production",
                topic: "dev.gotpkg.pkg",
            }),
        ).rejects.toMatchObject({ code: "push.unsupported" });
    });

    it("moves a device token to the account that registered it last", async () => {
        const { context, admin } = await subscribed();
        await putPushSubscription(context, admin.memberId, "client-9", {
            token,
            environment: "production",
            topic: "dev.gotpkg.pkg",
        });
        const rows = await context.persistence.db.select().from(pushSubscriptions);
        expect(rows.map(row => row.memberId)).toEqual([admin.memberId]);
    });
});

describe("drainNotifications", () => {
    it("sends a generic alert with an opaque reference, once", async () => {
        const { context, receipt } = await subscribed();
        expect(await drainNotifications(context)).toMatchObject({ claimed: 1, accepted: 1 });
        expect(context.notifications.batches).toEqual([
            [
                expect.objectContaining({
                    token,
                    environment: "production",
                    topic: "dev.gotpkg.pkg",
                    payload: {
                        aps: {
                            alert: {
                                title: "New build",
                                body: "A new build is available. Open pkg to see it.",
                            },
                            sound: "default",
                        },
                        pkg: {
                            origin: "https://server.example.com",
                            app: receipt.app.id,
                            artifact: receipt.artifact.id,
                        },
                    },
                }),
            ],
        ]);
        expect((await outbox(context))[0]?.state).toBe("delivered");
        expect(await drainNotifications(context)).toMatchObject({ claimed: 0 });
    });

    it("seals the build's details for a subscription with a content key", async () => {
        const context = await testContext({ uploadPartBytes: 4096 });
        const admin = await seedMember(context, "admin@example.com", "administrator");
        const member = await seedMember(context, "member@example.com");
        await putPushSubscription(context, member.memberId, "client-1", {
            token,
            environment: "production",
            topic: "dev.gotpkg.pkg",
            contentKey,
        });
        const receipt = await publishFixture(
            context,
            asPublisher(admin),
            { version: "2.4", build: "418" },
            {
                notes: "\n  Boxes open straight to the newest photos.\n- Share a box with one link.",
            },
        );
        await drainNotifications(context);
        const [delivery] = context.notifications.batches.flat();
        const { aps, pkg } = delivery?.payload ?? {};
        expect(aps).toEqual({
            alert: { title: "New build", body: "A new build is available. Open pkg to see it." },
            sound: "default",
            "mutable-content": 1,
        });
        const reference = `https://server.example.com\n${receipt.app.id}\n${receipt.artifact.id}`;
        expect(await openSealed(pkg?.sealed ?? "", reference)).toEqual({
            name: "Boxie",
            version: "2.4",
            build: "418",
            notes: "Boxes open straight to the newest photos.",
        });
        // Another reference or another key does not open them.
        await expect(openSealed(pkg?.sealed ?? "", `${reference}x`)).rejects.toMatchObject({
            name: "OperationError",
        });
        await expect(
            openSealed(pkg?.sealed ?? "", reference, new Uint8Array(32)),
        ).rejects.toMatchObject({ name: "OperationError" });
    });

    it("leaves out empty notes and shortens long ones", async () => {
        const context = await testContext({ uploadPartBytes: 4096 });
        const admin = await seedMember(context, "admin@example.com", "administrator");
        const member = await seedMember(context, "member@example.com");
        await putPushSubscription(context, member.memberId, "client-1", {
            token,
            environment: "production",
            topic: "dev.gotpkg.pkg",
            contentKey,
        });
        const first = await publishFixture(context, asPublisher(admin));
        const second = await publishFixture(
            context,
            asPublisher(admin),
            { build: "101" },
            { notes: "x".repeat(400), expectedCurrentArtifactId: first.artifact.id },
        );
        await drainNotifications(context);
        const opened = await Promise.all(
            context.notifications.batches.flat().map(delivery => {
                const { origin, app, artifact, sealed } = delivery.payload.pkg;
                return openSealed(sealed ?? "", `${origin}\n${app}\n${artifact}`);
            }),
        );
        expect(opened).toContainEqual({ name: "Boxie", version: "1.0", build: "100" });
        expect(opened).toContainEqual({
            name: "Boxie",
            version: "1.0",
            build: "101",
            notes: `${"x".repeat(179)}…`,
        });
        expect(second.artifact.id).not.toBe(first.artifact.id);
    });

    it("never sends one row from two concurrent drains", async () => {
        const { context } = await subscribed();
        await Promise.all([
            drainNotifications(context),
            drainNotifications(context),
            drainNotifications(context),
        ]);
        expect(context.notifications.batches.flat()).toHaveLength(1);
    });

    it("retries transient failures with backoff, then gives up visibly", async () => {
        const { context, admin } = await subscribed();
        context.notifications.respond = delivery => ({
            id: delivery.id,
            outcome: "retryable",
            reason: "TooManyRequests",
        });
        await drainNotifications(context);
        expect((await outbox(context))[0]).toMatchObject({
            state: "pending",
            attempts: 1,
            lastError: "TooManyRequests",
        });
        expect(await drainNotifications(context)).toMatchObject({ claimed: 0 });
        context.clock.advance(minute);
        await drainNotifications(context);
        context.clock.advance(2 * minute);
        await drainNotifications(context);
        const [row] = await outbox(context);
        expect(row).toMatchObject({ state: "failed", attempts: 3 });
        const failures = await listNotificationFailures(context, admin, {});
        expect(failures.items).toEqual([
            expect.objectContaining({
                state: "failed",
                attempts: 3,
                member: expect.objectContaining({ email: "member@example.com" }),
            }),
        ]);
    });

    it("treats an unreachable sender as transient", async () => {
        const { context } = await subscribed();
        context.notifications.unreachable = true;
        expect(await drainNotifications(context)).toMatchObject({ retrying: 1 });
        context.notifications.unreachable = false;
        context.clock.advance(minute);
        expect(await drainNotifications(context)).toMatchObject({ accepted: 1 });
    });

    it("removes invalidated tokens and reports them", async () => {
        const { context, admin } = await subscribed();
        context.notifications.respond = delivery => ({
            id: delivery.id,
            outcome: "token-invalid",
            reason: "Unregistered",
        });
        expect(await drainNotifications(context)).toMatchObject({ tokenInvalidated: 1 });
        expect(await context.persistence.db.select().from(pushSubscriptions)).toEqual([]);
        expect((await listNotificationFailures(context, admin, {})).items[0]?.state).toBe(
            "token-invalidated",
        );
    });

    it("cancels deliveries to members who unsubscribed, and fails them without APNs", async () => {
        const { context, member } = await subscribed();
        await deletePushSubscription(context, member.memberId, "client-1");
        expect(await drainNotifications(context)).toMatchObject({ cancelled: 1 });
        const unconfigured = await subscribed();
        const withoutSender = { ...unconfigured.context, notifications: null };
        expect(await drainNotifications(withoutSender)).toMatchObject({ failed: 1 });
    });
});

describe("deleteClient", () => {
    it("revokes the installation's update credential and push subscription", async () => {
        const { context, member } = await subscribed();
        const issued = await issueUpdateCredential(context, member.memberId, "client-1");
        await deleteClient(context, member.memberId, "client-1");
        await expect(
            authenticateUpdateCredential(context, issued.credential),
        ).rejects.toMatchObject({ code: "update.credential-revoked" });
        expect(await context.persistence.db.select().from(pushSubscriptions)).toEqual([]);
    });
});
