import type { StoreContext } from "@gotpkg/store-core";
import type { BetterAuthPlugin } from "better-auth";

import { acceptInvitation, inspectInvitation, renewInvitation } from "@gotpkg/store-core";
import { APIError, createAuthEndpoint, originCheckMiddleware } from "better-auth/api";
import { setSessionCookie } from "better-auth/cookies";
import { z } from "zod";

import { withStoreErrors } from "./errors";

const token = z
    .string()
    .min(1)
    .max(512)
    .meta({ description: "The token from the invitation link." });

const invitationStates = ["valid", "expired", "used", "superseded", "withdrawn", "not-found"];

/**
 * The invitation endpoints the website's join page calls, inside Better Auth so accepting one
 * sets Better Auth's own session cookie. store-core owns the rules: an invitation works only for
 * its address, once, until it expires, and a newer link replaces an older one.
 */
export function invitationPlugin(context: StoreContext) {
    return {
        id: "pkg-store-invitations",
        endpoints: {
            inspectInvitation: createAuthEndpoint(
                "/invitation/inspect",
                {
                    method: "POST",
                    body: z.object({ token }),
                    metadata: {
                        openapi: {
                            operationId: "inspectInvitation",
                            summary: "Describe an invitation link without using it.",
                            description:
                                "Read-only. Lets the join page say what the person is joining, or offer a fresh link for an expired one.",
                            responses: {
                                200: {
                                    description: "The invitation's state.",
                                    content: {
                                        "application/json": {
                                            schema: {
                                                type: "object",
                                                required: [
                                                    "state",
                                                    "email",
                                                    "expiresAt",
                                                    "storeName",
                                                ],
                                                properties: {
                                                    state: {
                                                        type: "string",
                                                        "x-extensible-enum": invitationStates,
                                                        description:
                                                            "Handle values you do not know.",
                                                    },
                                                    email: { type: ["string", "null"] },
                                                    expiresAt: {
                                                        type: ["string", "null"],
                                                        format: "date-time",
                                                    },
                                                    storeName: { type: "string" },
                                                },
                                            },
                                        },
                                    },
                                },
                            },
                        },
                    },
                },
                async ctx => {
                    const invitation = await inspectInvitation(context, ctx.body.token);
                    return ctx.json({
                        state: invitation.state,
                        email: invitation.email,
                        expiresAt: invitation.expiresAt?.toISOString() ?? null,
                        storeName: context.config.public.name,
                    });
                },
            ),

            acceptInvitation: createAuthEndpoint(
                "/invitation/accept",
                {
                    method: "POST",
                    body: z.object({
                        token,
                        name: z
                            .string()
                            .max(100)
                            .meta({ description: "The person's display name." }),
                    }),
                    use: [originCheckMiddleware],
                    metadata: {
                        openapi: {
                            operationId: "acceptInvitation",
                            summary: "Join the store with an invitation link and sign in.",
                            description:
                                "Creates the account for the invited address (or reactivates a re-invited one) and sets the session cookie. Works once per link, only before it expires and only while it is the newest link for its address. Errors carry the code invitation.not-found, invitation.expired, invitation.used, invitation.superseded, invitation.withdrawn or member.name-required.",
                            responses: {
                                200: {
                                    description: "Joined and signed in.",
                                    content: {
                                        "application/json": {
                                            schema: {
                                                type: "object",
                                                required: ["memberId", "email"],
                                                properties: {
                                                    memberId: { type: "string" },
                                                    email: { type: "string" },
                                                },
                                            },
                                        },
                                    },
                                },
                            },
                        },
                    },
                },
                async ctx => {
                    const accepted = await withStoreErrors(() =>
                        acceptInvitation(context, { token: ctx.body.token, name: ctx.body.name }),
                    );
                    const { internalAdapter } = ctx.context;
                    const user = await internalAdapter.findUserById(accepted.memberId);
                    const session = await internalAdapter.createSession(accepted.memberId);
                    if (user === null || session === null) {
                        // The account exists; the person can still sign in with a sign-in link.
                        throw new APIError("INTERNAL_SERVER_ERROR", {
                            code: "SESSION_NOT_CREATED",
                            message: "Joined, but signing in failed. Request a sign-in link.",
                        });
                    }
                    await setSessionCookie(ctx, { session, user });
                    return ctx.json({ memberId: accepted.memberId, email: accepted.email });
                },
            ),

            renewInvitation: createAuthEndpoint(
                "/invitation/renew",
                {
                    method: "POST",
                    body: z.object({ token }),
                    metadata: {
                        openapi: {
                            operationId: "renewInvitation",
                            summary: "Ask for a fresh invitation in place of an expired link.",
                            description:
                                "Always answers the same way. A fresh invitation is emailed only while the address is still invited.",
                            responses: {
                                200: {
                                    description: "Received.",
                                    content: {
                                        "application/json": {
                                            schema: {
                                                type: "object",
                                                required: ["status"],
                                                properties: { status: { type: "boolean" } },
                                            },
                                        },
                                    },
                                },
                            },
                        },
                    },
                },
                async ctx => {
                    await renewInvitation(context, ctx.body.token);
                    return ctx.json({ status: true });
                },
            ),
        },
        rateLimit: [
            {
                pathMatcher: (path: string) => path.startsWith("/invitation/"),
                window: 60,
                max: 10,
            },
        ],
    } satisfies BetterAuthPlugin;
}
