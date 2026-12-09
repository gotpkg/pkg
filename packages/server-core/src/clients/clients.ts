import { and, eq, isNull, ne, or } from "drizzle-orm";

import type { ServerContext } from "../context";
import { clientInstallations, pushSubscriptions, updateCredentials } from "../db/delivery";
import { ServerError } from "../errors";
import type { PushEnvironment } from "../ports";
import { newId } from "../tokens";
import { parseClientInstallationId } from "../updates/credentials";

export interface PushSubscription {
    readonly clientInstallationId: string;
    readonly environment: PushEnvironment;
    readonly topic: string;
    readonly createdAt: Date;
    readonly updatedAt: Date;
}

/**
 * Registers a pkg installation's APNs token, replacing its previous one. The topic must be the
 * configured pkg app and the server must have APNs credentials for its team; a device token
 * belongs to one subscription, so a token another account registered moves here.
 */
export async function putPushSubscription(
    context: ServerContext,
    memberId: string,
    clientInstallationId: string,
    registration: {
        readonly token: string;
        readonly environment: PushEnvironment;
        readonly topic: string;
        /** 32 bytes in base64, validated at the API boundary. */
        readonly contentKey?: string;
    },
): Promise<PushSubscription> {
    const clientId = parseClientInstallationId(clientInstallationId);
    const { pkgApp } = context.config.public;
    if (!context.config.private.apns || registration.topic !== pkgApp.bundleId) {
        throw new ServerError(
            "push.unsupported",
            `This server sends notifications only to ${pkgApp.bundleId} signed by team ${pkgApp.teamId}${context.config.private.apns ? "" : ", and has no APNs key configured"}.`,
        );
    }
    if (!/^([0-9A-Fa-f]{2}){16,256}$/.test(registration.token)) {
        throw new ServerError("push.invalid-token", "The device token must be hexadecimal.");
    }
    const token = registration.token.toLowerCase();
    const { db } = context.persistence;
    const now = context.clock.now();
    const mine = and(
        eq(pushSubscriptions.memberId, memberId),
        eq(pushSubscriptions.clientInstallationId, clientId),
    );
    await context.persistence.atomic([
        db
            .delete(pushSubscriptions)
            .where(
                and(
                    eq(pushSubscriptions.token, token),
                    eq(pushSubscriptions.environment, registration.environment),
                    or(
                        ne(pushSubscriptions.memberId, memberId),
                        ne(pushSubscriptions.clientInstallationId, clientId),
                    ),
                ),
            ),
        db
            .insert(clientInstallations)
            .values({ memberId, id: clientId, createdAt: now, lastSeenAt: now })
            .onConflictDoUpdate({
                target: [clientInstallations.memberId, clientInstallations.id],
                set: { lastSeenAt: now },
            }),
        db
            .insert(pushSubscriptions)
            .values({
                id: newId(context.random, "sub"),
                memberId,
                clientInstallationId: clientId,
                token,
                environment: registration.environment,
                topic: registration.topic,
                contentKey: registration.contentKey ?? null,
                createdAt: now,
                updatedAt: now,
            })
            .onConflictDoUpdate({
                target: [pushSubscriptions.memberId, pushSubscriptions.clientInstallationId],
                set: {
                    token,
                    environment: registration.environment,
                    topic: registration.topic,
                    contentKey: registration.contentKey ?? null,
                    updatedAt: now,
                },
            }),
    ]);
    const [row] = await db.select().from(pushSubscriptions).where(mine);
    if (!row) throw new Error("The push subscription vanished.");
    return {
        clientInstallationId: row.clientInstallationId,
        environment: row.environment,
        topic: row.topic,
        createdAt: row.createdAt,
        updatedAt: row.updatedAt,
    };
}

export async function deletePushSubscription(
    context: ServerContext,
    memberId: string,
    clientInstallationId: string,
): Promise<void> {
    await context.persistence.db
        .delete(pushSubscriptions)
        .where(
            and(
                eq(pushSubscriptions.memberId, memberId),
                eq(pushSubscriptions.clientInstallationId, clientInstallationId),
            ),
        );
}

/** Logging out: revokes the installation's update credentials and unsubscribes it. */
export async function deleteClient(
    context: ServerContext,
    memberId: string,
    clientInstallationId: string,
): Promise<void> {
    const { db } = context.persistence;
    const now = context.clock.now();
    await context.persistence.atomic([
        db
            .update(updateCredentials)
            .set({ revokedAt: now })
            .where(
                and(
                    eq(updateCredentials.memberId, memberId),
                    eq(updateCredentials.clientInstallationId, clientInstallationId),
                    isNull(updateCredentials.revokedAt),
                ),
            ),
        db
            .delete(pushSubscriptions)
            .where(
                and(
                    eq(pushSubscriptions.memberId, memberId),
                    eq(pushSubscriptions.clientInstallationId, clientInstallationId),
                ),
            ),
        db
            .delete(clientInstallations)
            .where(
                and(
                    eq(clientInstallations.memberId, memberId),
                    eq(clientInstallations.id, clientInstallationId),
                ),
            ),
    ]);
}
