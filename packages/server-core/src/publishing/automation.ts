import { and, asc, eq, gt, inArray, or } from "drizzle-orm";

import { auditStatement } from "../audit";
import type { ActiveMember, ServerContext } from "../context";
import { apps } from "../db/catalog";
import { allowList, automationCredentials } from "../db/membership";
import { ServerError } from "../errors";
import { memberActor, requireAdministrator } from "../membership/authorization";
import { cursorKey, type Page, type PageRequest, pageLimit, pageOf } from "../pagination";
import { hashSecret, newId, newSecret } from "../tokens";
import type { AutomationCaller } from "./publisher";

export interface AutomationCredential {
    readonly id: string;
    readonly name: string;
    readonly scopes: readonly ["publishing"];
    readonly appIds: readonly string[] | null;
    /** The secret's first characters, to recognize it. */
    readonly prefix: string;
    readonly createdAt: Date;
    readonly expiresAt: Date;
    readonly lastUsedAt: Date | null;
    readonly revokedAt: Date | null;
}

type CredentialRow = typeof automationCredentials.$inferSelect;

const day = 24 * 60 * 60 * 1000;

function present(row: CredentialRow): AutomationCredential {
    return {
        id: row.id,
        name: row.name,
        scopes: ["publishing"],
        appIds: row.appIds,
        prefix: row.prefix,
        createdAt: row.createdAt,
        expiresAt: row.expiresAt,
        lastUsedAt: row.lastUsedAt,
        revokedAt: row.revokedAt,
    };
}

/** Issues a publishing credential; the secret is in this result only. */
export async function createAutomationCredential(
    context: ServerContext,
    actor: ActiveMember,
    input: {
        readonly name: string;
        readonly expiresInDays?: number;
        readonly appIds?: readonly string[];
    },
): Promise<{ credential: AutomationCredential; secret: string }> {
    requireAdministrator(actor);
    const name = input.name.trim();
    const expiresInDays = input.expiresInDays ?? 90;
    if (name === "" || name.length > 100)
        throw new ServerError("request.invalid", "Name the credential in 1 to 100 characters.");
    if (!Number.isInteger(expiresInDays) || expiresInDays < 1 || expiresInDays > 366) {
        throw new ServerError("request.invalid", "A credential lasts 1 to 366 days.");
    }
    const appIds = input.appIds ? [...new Set(input.appIds)] : null;
    if (appIds && appIds.length > 0) {
        const found = await context.persistence.db
            .select({ id: apps.id })
            .from(apps)
            .where(inArray(apps.id, appIds));
        if (found.length !== appIds.length)
            throw new ServerError("app.not-found", "A listed app does not exist.");
    }
    const secret = newSecret(context.random, "pkgp_");
    const now = context.clock.now();
    const row: CredentialRow = {
        id: newId(context.random, "auc"),
        name,
        tokenHash: await hashSecret(context.sha256, secret),
        prefix: secret.slice(0, 12),
        createdBy: actor.memberId,
        appIds,
        createdAt: now,
        expiresAt: new Date(now.getTime() + expiresInDays * day),
        lastUsedAt: null,
        revokedAt: null,
    };
    await context.persistence.atomic([
        context.persistence.db.insert(automationCredentials).values(row),
        auditStatement(context, {
            action: "automation-credential.created",
            actor: memberActor(actor),
            subject: row.id,
            details: { name, appIds, expiresAt: row.expiresAt.toISOString() },
        }),
    ]);
    return { credential: present(row), secret };
}

export async function listAutomationCredentials(
    context: ServerContext,
    actor: ActiveMember,
    page: PageRequest,
): Promise<Page<AutomationCredential>> {
    requireAdministrator(actor);
    const limit = pageLimit(page);
    const after = cursorKey(page, 2);
    const rows = await context.persistence.db
        .select()
        .from(automationCredentials)
        .where(
            after
                ? or(
                      gt(automationCredentials.createdAt, new Date(Number(after[0]))),
                      and(
                          eq(automationCredentials.createdAt, new Date(Number(after[0]))),
                          gt(automationCredentials.id, String(after[1])),
                      ),
                  )
                : undefined,
        )
        .orderBy(asc(automationCredentials.createdAt), asc(automationCredentials.id))
        .limit(limit + 1);
    return pageOf(rows, limit, row => [row.createdAt.getTime(), row.id], present);
}

export async function revokeAutomationCredential(
    context: ServerContext,
    actor: ActiveMember,
    credentialId: string,
): Promise<AutomationCredential> {
    requireAdministrator(actor);
    const { db } = context.persistence;
    const [row] = await db
        .select()
        .from(automationCredentials)
        .where(eq(automationCredentials.id, credentialId));
    if (!row)
        throw new ServerError("automation.not-found", "No automation credential has this ID.");
    if (row.revokedAt) return present(row);
    const revokedAt = context.clock.now();
    await context.persistence.atomic([
        db
            .update(automationCredentials)
            .set({ revokedAt })
            .where(eq(automationCredentials.id, credentialId)),
        auditStatement(context, {
            action: "automation-credential.revoked",
            actor: memberActor(actor),
            subject: credentialId,
        }),
    ]);
    return present({ ...row, revokedAt });
}

/**
 * The credential behind a `pkgp_` secret. It works until it expires or is revoked, and only while
 * the administrator who issued it is still an active administrator.
 */
export async function authenticateAutomationCredential(
    context: ServerContext,
    secret: string,
): Promise<AutomationCaller> {
    const { db } = context.persistence;
    const now = context.clock.now();
    const [row] = await db
        .select({
            credential: automationCredentials,
            creatorRole: allowList.role,
            creatorState: allowList.state,
        })
        .from(automationCredentials)
        .leftJoin(allowList, eq(allowList.memberId, automationCredentials.createdBy))
        .where(eq(automationCredentials.tokenHash, await hashSecret(context.sha256, secret)));
    const credential = row?.credential;
    const valid =
        credential &&
        !credential.revokedAt &&
        credential.expiresAt > now &&
        row.creatorRole === "administrator" &&
        row.creatorState === "active";
    if (!valid)
        throw new ServerError(
            "automation.credential-invalid",
            "The automation credential is not valid.",
        );
    await db
        .update(automationCredentials)
        .set({ lastUsedAt: now })
        .where(eq(automationCredentials.id, credential.id));
    return { id: credential.id, appIds: credential.appIds, createdBy: credential.createdBy };
}
