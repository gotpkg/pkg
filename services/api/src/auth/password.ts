import type { BetterAuthPlugin } from "better-auth";

import { APIError, createAuthEndpoint, freshSessionMiddleware } from "better-auth/api";
import { z } from "zod";

import { hasVerifiedTotp, revokeOtherSessions } from "./sessions";

export const USERNAME_LENGTH = { min: 3, max: 30 } as const;

const usernamePattern = /^[a-zA-Z0-9_.]+$/;

/**
 * Adding a password. Better Auth offers no HTTP endpoint for it, and the server's rule needs one:
 * a password can be added only after a TOTP authenticator is verified, so password sign-in is
 * never possible without TOTP.
 */
export function passwordPlugin() {
    return {
        id: "pkg-server-password",
        endpoints: {
            addPassword: createAuthEndpoint(
                "/password/set",
                {
                    method: "POST",
                    use: [freshSessionMiddleware],
                    body: z.object({
                        password: z
                            .string()
                            .meta({ description: "The new password: 12 to 256 characters." }),
                        username: z.string().optional().meta({
                            description:
                                "Optional username for /sign-in/username: 3 to 30 letters, digits, underscores or dots. Stored lowercased.",
                        }),
                    }),
                    metadata: {
                        openapi: {
                            operationId: "addPassword",
                            summary:
                                "Add a password to an account that has a verified TOTP authenticator.",
                            description:
                                "Needs a session created in the last 10 minutes and a verified TOTP authenticator; password sign-in always asks for a TOTP code. Signs out every other session. An account that already has a password changes it with /change-password.",
                            responses: {
                                200: {
                                    description: "The password was added.",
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
                    const { session, user } = ctx.context.session;
                    const { internalAdapter, password } = ctx.context;
                    if (!(await hasVerifiedTotp(ctx, user))) {
                        throw new APIError("FORBIDDEN", {
                            code: "TOTP_REQUIRED",
                            message: "Verify a TOTP authenticator before adding a password.",
                        });
                    }
                    if ((await internalAdapter.findCredentialAccount(user.id)) !== null) {
                        throw new APIError("BAD_REQUEST", {
                            code: "PASSWORD_ALREADY_SET",
                            message: "This account has a password; change it instead.",
                        });
                    }
                    const { minPasswordLength, maxPasswordLength } = password.config;
                    const length = ctx.body.password.length;
                    if (length < minPasswordLength || length > maxPasswordLength) {
                        throw new APIError("BAD_REQUEST", {
                            code: "INVALID_PASSWORD_LENGTH",
                            message: `Use ${minPasswordLength} to ${maxPasswordLength} characters.`,
                        });
                    }
                    if (ctx.body.username !== undefined) {
                        await claimUsername(ctx, user.id, ctx.body.username);
                    }
                    await internalAdapter.linkAccount({
                        userId: user.id,
                        providerId: "credential",
                        accountId: user.id,
                        password: await password.hash(ctx.body.password),
                    });
                    await revokeOtherSessions(ctx, user.id, session.token);
                    return ctx.json({ status: true });
                },
            ),
        },
    } satisfies BetterAuthPlugin;
}

type UsernameContext = {
    context: {
        adapter: {
            findOne<T>(query: {
                model: string;
                where: { field: string; value: string }[];
            }): Promise<T | null>;
        };
        internalAdapter: {
            updateUser(userId: string, data: Record<string, unknown>): Promise<unknown>;
        };
    };
};

async function claimUsername(ctx: UsernameContext, userId: string, requested: string) {
    const username = requested.trim().toLowerCase();
    if (
        username.length < USERNAME_LENGTH.min ||
        username.length > USERNAME_LENGTH.max ||
        !usernamePattern.test(username)
    ) {
        throw new APIError("BAD_REQUEST", {
            code: "INVALID_USERNAME",
            message: `Use ${USERNAME_LENGTH.min} to ${USERNAME_LENGTH.max} letters, digits, underscores or dots.`,
        });
    }
    const holder = await ctx.context.adapter.findOne<{ id: string }>({
        model: "user",
        where: [{ field: "username", value: username }],
    });
    if (holder !== null && holder.id !== userId) {
        throw new APIError("BAD_REQUEST", {
            code: "USERNAME_IS_ALREADY_TAKEN",
            message: "That username is taken.",
        });
    }
    await ctx.context.internalAdapter.updateUser(userId, {
        username,
        displayUsername: requested.trim(),
    });
}
