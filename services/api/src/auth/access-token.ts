import type { StoreDatabase } from "@gotpkg/store-core";

import { oauthAccessToken } from "@gotpkg/store-core/db";
import { eq } from "drizzle-orm";

import { sha256Hex } from "../crypto";
import { apiAudience, OAUTH_CLIENTS, TOKEN_PREFIX } from "./constants";

/** Who an OAuth access token speaks for, once every check passed. */
export type AccessTokenHolder = { userId: string; clientId: string };

const KNOWN_CLIENTS = new Set<string>(Object.values(OAUTH_CLIENTS).map(client => client.clientId));

/**
 * Validates an opaque OAuth access token against the database on every request: it must exist
 * (only its hash is stored), be unexpired and unrevoked, have been issued to pkg-ios or pkg-cli,
 * and name this store's API as its audience, so a token from another store is refused. Whether
 * its user is still an active member is the caller's next check.
 */
export async function validateAccessToken(
    db: StoreDatabase,
    origin: string,
    presented: string,
    now: Date,
): Promise<AccessTokenHolder | null> {
    if (!presented.startsWith(TOKEN_PREFIX.accessToken)) {
        return null;
    }
    const hash = await sha256Hex(presented.slice(TOKEN_PREFIX.accessToken.length));
    const [token] = await db
        .select({
            userId: oauthAccessToken.userId,
            clientId: oauthAccessToken.clientId,
            resources: oauthAccessToken.resources,
            expiresAt: oauthAccessToken.expiresAt,
            revoked: oauthAccessToken.revoked,
        })
        .from(oauthAccessToken)
        .where(eq(oauthAccessToken.token, hash))
        .limit(1);
    if (
        token === undefined ||
        token.userId === null ||
        token.revoked !== null ||
        token.expiresAt.getTime() <= now.getTime() ||
        !KNOWN_CLIENTS.has(token.clientId) ||
        !hasAudience(token.resources, apiAudience(origin))
    ) {
        return null;
    }
    return { userId: token.userId, clientId: token.clientId };
}

/** Better Auth's adapter writes JSON columns as JSON text, so the column may read back encoded once more. */
function hasAudience(resources: unknown, audience: string): boolean {
    const list: unknown = typeof resources === "string" ? JSON.parse(resources) : resources;
    return Array.isArray(list) && list.includes(audience);
}
