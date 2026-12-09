import type { AuthRevocation, Persistence } from "@gotpkg/server-core";

import { oauthAccessToken, oauthRefreshToken, session } from "@gotpkg/server-core/db";
import { count, eq } from "drizzle-orm";

/**
 * server-core's AuthRevocation port over Better Auth's tables, the same on D1 and SQLite: removing
 * a member deletes their sessions and OAuth tokens in the same batch that disables the account.
 */
export function authRevocation(persistence: Persistence): AuthRevocation {
    const { db } = persistence;
    return {
        async countMemberCredentials(memberId) {
            const [sessions] = await db
                .select({ n: count() })
                .from(session)
                .where(eq(session.userId, memberId));
            const [accessTokens] = await db
                .select({ n: count() })
                .from(oauthAccessToken)
                .where(eq(oauthAccessToken.userId, memberId));
            const [refreshTokens] = await db
                .select({ n: count() })
                .from(oauthRefreshToken)
                .where(eq(oauthRefreshToken.userId, memberId));
            return {
                sessions: sessions?.n ?? 0,
                oauthTokens: (accessTokens?.n ?? 0) + (refreshTokens?.n ?? 0),
            };
        },

        memberStatements(memberId) {
            // Access tokens reference refresh tokens, so they go first.
            return [
                db.delete(oauthAccessToken).where(eq(oauthAccessToken.userId, memberId)),
                db.delete(oauthRefreshToken).where(eq(oauthRefreshToken.userId, memberId)),
                db.delete(session).where(eq(session.userId, memberId)),
            ];
        },
    };
}
