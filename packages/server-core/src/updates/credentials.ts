import { and, eq, gt, isNull, or } from "drizzle-orm";

import type { ServerContext } from "../context";
import { clientInstallations, updateCredentials } from "../db/delivery";
import { allowList } from "../db/membership";
import { ServerError } from "../errors";
import { hashSecret, newId, newSecret } from "../tokens";

/** The member and pkg installation an update credential speaks for. */
export interface UpdateCaller {
    readonly credentialId: string;
    readonly memberId: string;
    readonly clientInstallationId: string;
    /** The pkg signing team: the credential covers only apps signed by it. */
    readonly teamId: string;
}

export interface IssuedUpdateCredential {
    /** `pkgu_` and the secret; the server keeps only its hash. */
    readonly credential: string;
    readonly expiresAt: Date;
    readonly origin: string;
    readonly protocolVersion: 1;
}

export function parseClientInstallationId(id: string): string {
    if (!/^[A-Za-z0-9._-]{1,128}$/.test(id)) {
        throw new ServerError(
            "request.invalid",
            "A client installation ID has 1 to 128 letters, digits, dots, dashes or underscores.",
        );
    }
    return id;
}

/**
 * Issues the shared update credential for a pkg installation, bound to the member, that
 * installation and the configured pkg signing team. A credential it replaces keeps working for
 * the configured overlap (at most 24 hours), never past its own expiry.
 */
export async function issueUpdateCredential(
    context: ServerContext,
    memberId: string,
    clientInstallationId: string,
): Promise<IssuedUpdateCredential> {
    const clientId = parseClientInstallationId(clientInstallationId);
    const { db } = context.persistence;
    const { limits } = context.config;
    const now = context.clock.now();
    const credential = newSecret(context.random, "pkgu_");
    const expiresAt = new Date(now.getTime() + limits.updateCredentialLifetimeMs);
    const graceUntil = new Date(now.getTime() + limits.updateCredentialOverlapMs);
    const forClient = and(
        eq(updateCredentials.memberId, memberId),
        eq(updateCredentials.clientInstallationId, clientId),
    );
    await context.persistence.atomic([
        db
            .insert(clientInstallations)
            .values({ memberId, id: clientId, createdAt: now, lastSeenAt: now })
            .onConflictDoUpdate({
                target: [clientInstallations.memberId, clientInstallations.id],
                set: { lastSeenAt: now },
            }),
        db
            .update(updateCredentials)
            .set({ graceUntil })
            .where(
                and(
                    forClient,
                    isNull(updateCredentials.revokedAt),
                    or(
                        isNull(updateCredentials.graceUntil),
                        gt(updateCredentials.graceUntil, graceUntil),
                    ),
                ),
            ),
        db.insert(updateCredentials).values({
            id: newId(context.random, "upc"),
            tokenHash: await hashSecret(context.sha256, credential),
            memberId,
            clientInstallationId: clientId,
            teamId: context.config.public.pkgApp.teamId,
            createdAt: now,
            expiresAt,
        }),
    ]);
    return { credential, expiresAt, origin: context.config.public.origin, protocolVersion: 1 };
}

export async function revokeUpdateCredentials(
    context: ServerContext,
    memberId: string,
    clientInstallationId: string,
): Promise<void> {
    await context.persistence.db
        .update(updateCredentials)
        .set({ revokedAt: context.clock.now() })
        .where(
            and(
                eq(updateCredentials.memberId, memberId),
                eq(updateCredentials.clientInstallationId, clientInstallationId),
                isNull(updateCredentials.revokedAt),
            ),
        );
}

/** Revokes a credential found in the keychain from an earlier installation; holding it is enough. */
export async function revokeFoundUpdateCredential(
    context: ServerContext,
    credential: string,
): Promise<void> {
    await context.persistence.db
        .update(updateCredentials)
        .set({ revokedAt: context.clock.now() })
        .where(
            and(
                eq(updateCredentials.tokenHash, await hashSecret(context.sha256, credential)),
                isNull(updateCredentials.revokedAt),
            ),
        );
}

/**
 * Who an update protocol request comes from. Missing, expired and revoked credentials are
 * distinct refusals; a credential of a disabled member, or a rotated one past its overlap,
 * counts as revoked.
 */
export async function authenticateUpdateCredential(
    context: ServerContext,
    presented: string | null,
): Promise<UpdateCaller> {
    if (!presented)
        throw new ServerError(
            "update.credential-missing",
            "Connect pkg to the server to check for updates.",
        );
    const now = context.clock.now();
    const [row] = await context.persistence.db
        .select({ credential: updateCredentials, memberState: allowList.state })
        .from(updateCredentials)
        .leftJoin(allowList, eq(allowList.memberId, updateCredentials.memberId))
        .where(eq(updateCredentials.tokenHash, await hashSecret(context.sha256, presented)));
    const credential = row?.credential;
    const revoked =
        !credential ||
        credential.revokedAt !== null ||
        row.memberState !== "active" ||
        (credential.graceUntil !== null && credential.graceUntil <= now);
    if (revoked)
        throw new ServerError(
            "update.credential-revoked",
            "The update credential was revoked; open pkg to reconnect.",
        );
    if (credential.expiresAt <= now)
        throw new ServerError(
            "update.credential-expired",
            "The update credential expired; open pkg to renew it.",
        );
    return {
        credentialId: credential.id,
        memberId: credential.memberId,
        clientInstallationId: credential.clientInstallationId,
        teamId: credential.teamId,
    };
}
