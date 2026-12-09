import type { ServerContext } from "@gotpkg/server-core";

import { getActiveMember, normalizeEmail, ServerError } from "@gotpkg/server-core";
import {
    account,
    allowList,
    auditReceipts,
    grants,
    passkey,
    twoFactor,
    updateCredentials,
    user,
} from "@gotpkg/server-core/db";
import { and, count, eq, isNull } from "drizzle-orm";

import { createAuth } from "./auth/auth";

/** What recovery removed, or would remove in a dry run. */
export interface RecoveryReceipt {
    readonly dryRun: boolean;
    readonly email: string;
    readonly memberId: string;
    readonly removed: {
        readonly passkeys: number;
        readonly passwords: number;
        readonly totpAuthenticators: number;
        readonly sessions: number;
        readonly oauthTokens: number;
        readonly updateCredentials: number;
        readonly grants: number;
    };
    /** Whether a sign-in link was emailed to the account's address. Always false in a dry run. */
    readonly signInLinkSent: boolean;
    readonly at: string;
}

/**
 * The operator's way back in when every administrator lost access. It runs only with deployment
 * or database credentials; there is no HTTP route for it. It deletes the account's passkeys,
 * password and TOTP authenticator, revokes its sessions, OAuth tokens, update credentials and
 * download grants, records an audit receipt in the same atomic write, and emails a sign-in link
 * to the account's own address, which the operator put on the allow list.
 */
export async function recoverAccount(
    context: ServerContext,
    options: { email?: string; dryRun: boolean },
): Promise<RecoveryReceipt> {
    const email = normalizeEmail(options.email ?? context.config.private.adminEmail);
    const { db } = context.persistence;
    const [entry] = await db
        .select({ memberId: allowList.memberId })
        .from(allowList)
        .where(eq(allowList.email, email));
    const memberId = entry?.memberId ?? null;
    if (memberId === null || (await getActiveMember(context, memberId)) === null) {
        throw new ServerError("member.inactive", `${email} has no active account to recover.`);
    }
    const removed = await credentialCounts(context, memberId);
    const at = context.clock.now();
    const receipt = { dryRun: options.dryRun, email, memberId, removed, at: at.toISOString() };
    if (options.dryRun) {
        return { ...receipt, signInLinkSent: false };
    }
    await context.persistence.atomic([
        db.delete(passkey).where(eq(passkey.userId, memberId)),
        db
            .delete(account)
            .where(and(eq(account.userId, memberId), eq(account.providerId, "credential"))),
        db.delete(twoFactor).where(eq(twoFactor.userId, memberId)),
        db.update(user).set({ twoFactorEnabled: false }).where(eq(user.id, memberId)),
        ...context.authRevocation.memberStatements(memberId),
        db
            .update(updateCredentials)
            .set({ revokedAt: at })
            .where(
                and(eq(updateCredentials.memberId, memberId), isNull(updateCredentials.revokedAt)),
            ),
        db.delete(grants).where(eq(grants.memberId, memberId)),
        db.insert(auditReceipts).values({
            id: `aud_${crypto.randomUUID()}`,
            action: "member.recovered",
            actor: "operator",
            subject: email,
            details: { memberId, removed },
            createdAt: at,
        }),
    ]);
    // The ordinary sign-in link request: server-core sends the link to an active member's address.
    const auth = createAuth({ context, clientAddressHeader: "x-operator-recovery" });
    const sent = await auth.api.signInMagicLink({
        body: { email, callbackURL: "/" },
        headers: new Headers(),
    });
    return { ...receipt, signInLinkSent: sent.status };
}

async function credentialCounts(
    context: ServerContext,
    memberId: string,
): Promise<RecoveryReceipt["removed"]> {
    const { db } = context.persistence;
    const total = async (rows: Promise<{ n: number }[]>) => (await rows)[0]?.n ?? 0;
    const tokens = await context.authRevocation.countMemberCredentials(memberId);
    return {
        passkeys: await total(
            db.select({ n: count() }).from(passkey).where(eq(passkey.userId, memberId)),
        ),
        passwords: await total(
            db
                .select({ n: count() })
                .from(account)
                .where(and(eq(account.userId, memberId), eq(account.providerId, "credential"))),
        ),
        totpAuthenticators: await total(
            db.select({ n: count() }).from(twoFactor).where(eq(twoFactor.userId, memberId)),
        ),
        sessions: tokens.sessions,
        oauthTokens: tokens.oauthTokens,
        updateCredentials: await total(
            db
                .select({ n: count() })
                .from(updateCredentials)
                .where(
                    and(
                        eq(updateCredentials.memberId, memberId),
                        isNull(updateCredentials.revokedAt),
                    ),
                ),
        ),
        grants: await total(
            db.select({ n: count() }).from(grants).where(eq(grants.memberId, memberId)),
        ),
    };
}

/** What the operator command printed and how it ended. */
export interface RecoveryOutcome {
    readonly exitCode: number;
    readonly stdout: string;
    readonly stderr: string;
}

/**
 * The operator command both deployments run: `[--email <address>] [--dry-run]`. The receipt is
 * JSON on stdout; problems go to stderr.
 */
export async function recoveryCommand(
    context: ServerContext,
    argv: readonly string[],
): Promise<RecoveryOutcome> {
    const options: { email?: string; dryRun: boolean } = { dryRun: false };
    for (let index = 0; index < argv.length; index += 1) {
        const argument = argv[index];
        if (argument === "--dry-run") {
            options.dryRun = true;
        } else if (argument === "--email" && argv[index + 1] !== undefined) {
            options.email = argv[index + 1];
            index += 1;
        } else {
            return {
                exitCode: 2,
                stdout: "",
                stderr: `Unknown argument ${argument}. Usage: [--email <address>] [--dry-run]\n`,
            };
        }
    }
    try {
        const receipt = await recoverAccount(context, options);
        return { exitCode: 0, stdout: `${JSON.stringify(receipt, null, 2)}\n`, stderr: "" };
    } catch (error) {
        return {
            exitCode: 1,
            stdout: "",
            stderr: `${error instanceof Error ? error.message : String(error)}\n`,
        };
    }
}
