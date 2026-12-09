import type { ServerContext } from "@gotpkg/server-core";

import { requestSignInLink } from "@gotpkg/server-core";
import { verification } from "@gotpkg/server-core/db";
import { and, like, ne, sql } from "drizzle-orm";

import { sha256Hex } from "../crypto";
import { signInLinkMessage } from "../email/messages";

/**
 * Better Auth's magic link callback. server-core decides what the address gets: an active member
 * a sign-in link; an invited address a fresh invitation, which server-core sends itself; anyone
 * else nothing. The caller sees the same answer in every case, including when delivery fails.
 */
export async function sendSignInLink(
    context: ServerContext,
    link: { email: string; url: string; token: string },
): Promise<void> {
    const decision = await requestSignInLink(context, link.email);
    if (decision.action !== "magic-link") {
        return;
    }
    await supersedeOlderLinks(context, link.email, link.token);
    const minutes = Math.round(context.config.limits.signInLinkLifetimeMs / 60_000);
    try {
        await context.email.send(signInLinkMessage(link.email, link.url, minutes));
    } catch (error) {
        // Never log the link: report only that delivery failed, and why.
        console.error(`sign-in link: delivery failed: ${describe(error)}`);
    }
}

/** A newer sign-in link makes every older one for the address unusable. */
async function supersedeOlderLinks(context: ServerContext, email: string, token: string) {
    const current = `magic-link:${await sha256Hex(token)}`;
    await context.persistence.db
        .delete(verification)
        .where(
            and(
                like(verification.identifier, "magic-link:%"),
                ne(verification.identifier, current),
                sql`lower(trim(json_extract(${verification.value}, '$.email'))) = ${email.trim().toLowerCase()}`,
            ),
        );
}

function describe(error: unknown): string {
    return error instanceof Error ? error.message : "unknown error";
}
