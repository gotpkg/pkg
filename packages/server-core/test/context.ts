import { count, eq } from "drizzle-orm";

import { parseServerConfig, type ServerLimits } from "../src/config/config";
import type { ServerContext } from "../src/context";
import { oauthAccessToken, oauthRefreshToken, session } from "../src/db/auth-schema";
import type { AuthRevocation, ServerDatabase } from "../src/ports";
import {
    bufferingSha256,
    cryptoRandom,
    ManualClock,
    RecordingEmailSender,
    ScriptedNotificationDelivery,
} from "../src/testing/adapters";
import { FakeAppleDeveloper } from "../src/testing/apple";
import { MemoryArtifactStorage } from "../src/testing/memory-storage";
import { ScriptedWebhookTransport } from "../src/testing/webhooks";
import { memoryPersistence } from "./database";

export const testNow = new Date("2026-12-08T12:00:00.000Z");

export const testEnvironment = {
    PKG_SERVER_ORIGIN: "https://server.example.com",
    PKG_SERVER_PKG_TEAM_ID: "PKGTEAM123",
    PKG_SERVER_PKG_BUNDLE_ID: "dev.gotpkg.pkg",
    PKG_SERVER_AUTH_SECRET: "a".repeat(32),
    PKG_SERVER_ADMIN_EMAIL: "admin@example.com",
    PKG_SERVER_RESEND_API_KEY: "re_test",
    PKG_SERVER_EMAIL_FROM: "Example Server <pkg@example.com>",
    PKG_SERVER_APNS_KEY_ID: "KEY1234567",
    PKG_SERVER_APNS_TEAM_ID: "PKGTEAM123",
    PKG_SERVER_APNS_PRIVATE_KEY: "-----BEGIN PRIVATE KEY-----\nabc\n-----END PRIVATE KEY-----",
};

export interface TestContext extends ServerContext {
    readonly storage: MemoryArtifactStorage;
    readonly clock: ManualClock;
    readonly email: RecordingEmailSender;
    readonly notifications: ScriptedNotificationDelivery;
    /** An App Store Connect team; replace the context's `apple` with null for a server without one. */
    readonly apple: FakeAppleDeveloper;
    readonly webhooks: ScriptedWebhookTransport;
}

/** A server on an in-memory database with test doubles for every port. */
export async function testContext(
    limits: Partial<ServerLimits> = {},
    environment: Record<string, string | undefined> = {},
): Promise<TestContext> {
    const persistence = await memoryPersistence();
    return {
        config: parseServerConfig({ ...testEnvironment, ...environment }, "workers", limits),
        persistence,
        storage: new MemoryArtifactStorage(1024),
        clock: new ManualClock(testNow),
        sha256: bufferingSha256,
        random: cryptoRandom,
        email: new RecordingEmailSender(),
        notifications: new ScriptedNotificationDelivery(),
        authRevocation: betterAuthRevocation(persistence.db),
        apple: new FakeAppleDeveloper(),
        webhooks: new ScriptedWebhookTransport(),
    };
}

/** What services/api implements over Better Auth's tables. */
function betterAuthRevocation(db: ServerDatabase): AuthRevocation {
    return {
        async countMemberCredentials(memberId) {
            const [sessions] = await db
                .select({ total: count() })
                .from(session)
                .where(eq(session.userId, memberId));
            const [access] = await db
                .select({ total: count() })
                .from(oauthAccessToken)
                .where(eq(oauthAccessToken.userId, memberId));
            const [refresh] = await db
                .select({ total: count() })
                .from(oauthRefreshToken)
                .where(eq(oauthRefreshToken.userId, memberId));
            return {
                sessions: sessions?.total ?? 0,
                oauthTokens: (access?.total ?? 0) + (refresh?.total ?? 0),
            };
        },
        memberStatements(memberId) {
            return [
                db.delete(session).where(eq(session.userId, memberId)),
                db.delete(oauthAccessToken).where(eq(oauthAccessToken.userId, memberId)),
                db.delete(oauthRefreshToken).where(eq(oauthRefreshToken.userId, memberId)),
            ];
        },
    };
}
