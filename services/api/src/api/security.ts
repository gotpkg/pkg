import type {
    ActiveMember,
    AutomationCaller,
    ServerContext,
    UpdateCaller,
} from "@gotpkg/server-core";
import type { Context, MiddlewareHandler } from "hono";

import {
    authenticateAutomationCredential,
    authenticateUpdateCredential,
    getActiveMember,
} from "@gotpkg/server-core";
import { createMiddleware } from "hono/factory";

import type { Auth } from "../auth/auth";
import type { ApiEnv } from "./env";

import { validateAccessToken } from "../auth/access-token";
import { OAUTH_CLIENTS } from "../auth/constants";
import { problem } from "./problem";

/** The scheme names openapi.json declares, and the credential each one resolves. */
export type SchemeName = "session" | "bearer" | "automation" | "updateCredential";

/** Who is calling, once the operation's security requirement is satisfied. */
export type Caller =
    | {
          kind: "member";
          member: ActiveMember;
          scheme: "session" | "bearer";
          clientId: string | null;
      }
    | { kind: "automation"; credential: AutomationCaller }
    | { kind: "update"; update: UpdateCaller };

/** One alternative of an operation's `security`: schemes, each with its required role names. */
export type SecurityRequirement = { readonly [scheme: string]: readonly string[] };

const SCHEMES: Record<SchemeName, true> = {
    session: true,
    bearer: true,
    automation: true,
    updateCredential: true,
};

const AUTOMATION_PREFIX = "pkgp_";
const UPDATE_PREFIX = "pkgu_";

/**
 * The middleware enforcing an operation's `security`: any one requirement satisfied lets the
 * request through, with the caller in `c.var.caller`. Role names in a requirement narrow it:
 * `administrator` (the member's current role), `pkg-ios` (a token issued to the iOS client) and
 * `publishing` (an automation credential). A scheme this server does not enforce stops it from
 * starting rather than leave an operation open.
 */
export function securityMiddleware(
    context: ServerContext,
    auth: Auth,
    security: readonly SecurityRequirement[],
    operationId: string,
): MiddlewareHandler<ApiEnv>[] {
    if (security.length === 0) {
        return [];
    }
    for (const requirement of security) {
        for (const scheme of Object.keys(requirement)) {
            if (!(scheme in SCHEMES)) {
                throw new Error(
                    `${operationId} requires ${scheme}, which this server does not enforce`,
                );
            }
        }
    }
    const accepted = new Set(security.flatMap(requirement => Object.keys(requirement)));
    return [
        createMiddleware<ApiEnv>(async (c, next) => {
            const presented = presentedCredential(c);
            if (presented === null || !accepted.has(presented.scheme)) {
                return refusal(accepted, presented === null);
            }
            const caller = await resolveCaller(context, auth, c, presented);
            if (caller === null) {
                return problem(
                    401,
                    "auth.unauthenticated",
                    "Unauthorized",
                    "The credential is not valid.",
                );
            }
            if (!security.some(requirement => satisfies(caller, presented.scheme, requirement))) {
                return problem(
                    403,
                    "auth.forbidden",
                    "Forbidden",
                    "This credential may not do this.",
                );
            }
            c.set("caller", caller);
            await next();
        }),
    ];
}

type Presented = { scheme: SchemeName; secret: string };

/** The one credential a request carries: an Authorization bearer by its prefix, else the cookie. */
function presentedCredential(c: Context<ApiEnv>): Presented | null {
    const authorization = c.req.header("Authorization");
    if (authorization !== undefined) {
        const match = /^Bearer\s+(\S+)\s*$/i.exec(authorization);
        const secret = match?.[1] ?? "";
        if (secret.startsWith(UPDATE_PREFIX)) {
            return { scheme: "updateCredential", secret };
        }
        if (secret.startsWith(AUTOMATION_PREFIX)) {
            return { scheme: "automation", secret };
        }
        return { scheme: "bearer", secret };
    }
    return /(^|;\s*)(__Secure-)?pkg-server\.session_token=/.test(c.req.header("Cookie") ?? "")
        ? { scheme: "session", secret: "" }
        : null;
}

/** The update protocol reports a missing credential with its own code. */
function refusal(accepted: ReadonlySet<string>, missing: boolean): Response {
    if (accepted.size === 1 && accepted.has("updateCredential")) {
        return missing
            ? problem(
                  401,
                  "update.credential-missing",
                  "An update credential is required",
                  "Send the shared update credential as a bearer token.",
              )
            : problem(403, "auth.forbidden", "Forbidden", "Only an update credential works here.");
    }
    return missing
        ? problem(401, "auth.unauthenticated", "Unauthorized", "Sign in to continue.")
        : problem(
              403,
              "auth.forbidden",
              "Forbidden",
              "This kind of credential cannot be used here.",
          );
}

async function resolveCaller(
    context: ServerContext,
    auth: Auth,
    c: Context<ApiEnv>,
    presented: Presented,
): Promise<Caller | null> {
    switch (presented.scheme) {
        case "session": {
            const session = await auth.api.getSession({ headers: c.req.raw.headers });
            const member =
                session === null ? null : await getActiveMember(context, session.user.id);
            return member === null
                ? null
                : { kind: "member", member, scheme: "session", clientId: null };
        }
        case "bearer": {
            // Better Auth stamps its tokens with the system clock, so they are checked against it.
            const { origin } = context.config.public;
            const token = await validateAccessToken(
                context.persistence.db,
                origin,
                presented.secret,
                new Date(),
            );
            const member = token === null ? null : await getActiveMember(context, token.userId);
            return member === null || token === null
                ? null
                : { kind: "member", member, scheme: "bearer", clientId: token.clientId };
        }
        case "automation": {
            const credential = await authenticateAutomationCredential(context, presented.secret);
            const creator = await getActiveMember(context, credential.createdBy);
            return creator?.role === "administrator" ? { kind: "automation", credential } : null;
        }
        case "updateCredential":
            return {
                kind: "update",
                update: await authenticateUpdateCredential(context, presented.secret),
            };
    }
}

function satisfies(caller: Caller, scheme: SchemeName, requirement: SecurityRequirement): boolean {
    const roles = requirement[scheme];
    if (roles === undefined) {
        return false;
    }
    return roles.every(role => {
        switch (role) {
            case "administrator":
                return caller.kind === "member" && caller.member.role === "administrator";
            case "pkg-ios":
                return caller.kind === "member" && caller.clientId === OAUTH_CLIENTS.ios.clientId;
            case "publishing":
                return caller.kind === "automation";
            default:
                return false;
        }
    });
}
