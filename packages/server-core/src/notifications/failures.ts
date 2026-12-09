import { and, desc, eq, inArray, lt, or } from "drizzle-orm";

import type { ActiveMember, ServerContext } from "../context";
import { user } from "../db/auth-schema";
import { notificationOutbox } from "../db/delivery";
import { allowList } from "../db/membership";
import { requireAdministrator } from "../membership/authorization";
import { cursorKey, type Page, type PageRequest, pageLimit, pageOf } from "../pagination";
import type { PushEnvironment } from "../ports";

/** A delivery that stopped: retries ran out or APNs refused it, or its token was invalidated. */
export interface NotificationFailure {
    readonly id: string;
    readonly member: { readonly memberId: string; readonly name: string; readonly email: string };
    readonly appId: string;
    readonly artifactId: string;
    readonly environment: PushEnvironment;
    readonly state: "failed" | "token-invalidated";
    readonly attempts: number;
    readonly lastError: string | null;
    readonly updatedAt: Date;
}

export async function listNotificationFailures(
    context: ServerContext,
    actor: ActiveMember,
    page: PageRequest,
): Promise<Page<NotificationFailure>> {
    requireAdministrator(actor);
    const limit = pageLimit(page);
    const after = cursorKey(page, 2);
    const before = after
        ? or(
              lt(notificationOutbox.updatedAt, new Date(Number(after[0]))),
              and(
                  eq(notificationOutbox.updatedAt, new Date(Number(after[0]))),
                  lt(notificationOutbox.id, String(after[1])),
              ),
          )
        : undefined;
    const rows = await context.persistence.db
        .select({ row: notificationOutbox, name: user.name, email: allowList.email })
        .from(notificationOutbox)
        .innerJoin(user, eq(user.id, notificationOutbox.memberId))
        .innerJoin(allowList, eq(allowList.memberId, notificationOutbox.memberId))
        .where(and(inArray(notificationOutbox.state, ["failed", "token-invalidated"]), before))
        .orderBy(desc(notificationOutbox.updatedAt), desc(notificationOutbox.id))
        .limit(limit + 1);
    return pageOf(
        rows,
        limit,
        ({ row }) => [row.updatedAt.getTime(), row.id],
        ({ row, name, email }) => ({
            id: row.id,
            member: { memberId: row.memberId, name, email },
            appId: row.appId,
            artifactId: row.artifactId,
            environment: row.environment,
            state: row.state === "token-invalidated" ? "token-invalidated" : "failed",
            attempts: row.attempts,
            lastError: row.lastError,
            updatedAt: row.updatedAt,
        }),
    );
}
