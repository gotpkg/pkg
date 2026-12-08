import { count, eq } from "drizzle-orm";

import { parseStoreConfig, type StoreLimits } from "../src/config/config";
import type { StoreContext } from "../src/context";
import { oauthAccessToken, oauthRefreshToken, session } from "../src/db/auth-schema";
import type { AuthRevocation, StoreDatabase } from "../src/ports";
import {
    bufferingSha256,
    cryptoRandom,
    ManualClock,
    RecordingEmailSender,
    ScriptedNotificationDelivery,
} from "../src/testing/adapters";
import { MemoryArtifactStorage } from "../src/testing/memory-storage";
import { memoryPersistence } from "./database";

export const testNow = new Date("2026-12-08T12:00:00.000Z");

export const testEnvironment = {
    STORE_ORIGIN: "https://store.example.com",
    STORE_NAME: "Example Store",
    STORE_PKG_TEAM_ID: "PKGTEAM123",
    STORE_PKG_BUNDLE_ID: "dev.gotpkg.store",
    STORE_AUTH_SECRET: "a".repeat(32),
    STORE_ADMIN_EMAIL: "admin@example.com",
    STORE_RESEND_API_KEY: "re_test",
    STORE_EMAIL_FROM: "Example Store <store@example.com>",
    STORE_APNS_KEY_ID: "KEY1234567",
    STORE_APNS_TEAM_ID: "PKGTEAM123",
    STORE_APNS_PRIVATE_KEY: "-----BEGIN PRIVATE KEY-----\nabc\n-----END PRIVATE KEY-----",
};

export interface TestContext extends StoreContext {
    readonly storage: MemoryArtifactStorage;
    readonly clock: ManualClock;
    readonly email: RecordingEmailSender;
    readonly notifications: ScriptedNotificationDelivery;
}

/** A store on an in-memory database with test doubles for every port. */
export async function testContext(
    limits: Partial<StoreLimits> = {},
    environment: Record<string, string | undefined> = {},
): Promise<TestContext> {
    const persistence = await memoryPersistence();
    return {
        config: parseStoreConfig({ ...testEnvironment, ...environment }, "workers", limits),
        persistence,
        storage: new MemoryArtifactStorage(1024),
        clock: new ManualClock(testNow),
        sha256: bufferingSha256,
        random: cryptoRandom,
        email: new RecordingEmailSender(),
        notifications: new ScriptedNotificationDelivery(),
        authRevocation: betterAuthRevocation(persistence.db),
    };
}

/** What services/api implements over Better Auth's tables. */
function betterAuthRevocation(db: StoreDatabase): AuthRevocation {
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
