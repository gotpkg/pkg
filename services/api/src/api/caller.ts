import type { ActiveMember } from "@gotpkg/server-core";
import type { Context } from "hono";

import type { ApiEnv } from "./env";
import type { Caller } from "./security";

/**
 * The caller of an operation whose security admits only members. The security middleware ran
 * first, so anything else means the document and the handlers disagree.
 */
export function memberOf(c: Context<ApiEnv>): ActiveMember {
    const caller: Caller = c.var.caller;
    if (caller.kind !== "member") {
        throw new Error(`A ${caller.kind} credential reached a member-only operation`);
    }
    return caller.member;
}

/** The publisher of a publishing operation: an administrator, or an automation credential. */
export function publisherOf(c: Context<ApiEnv>) {
    const caller: Caller = c.var.caller;
    switch (caller.kind) {
        case "member":
            return { kind: "member", member: caller.member } as const;
        case "automation":
            return { kind: "automation", credential: caller.credential } as const;
        case "update":
            throw new Error("An update credential reached a publishing operation");
    }
}

/** The client installation behind an update-protocol request. */
export function updateCallerOf(c: Context<ApiEnv>) {
    const caller: Caller = c.var.caller;
    if (caller.kind !== "update") {
        throw new Error(`A ${caller.kind} credential reached the update protocol`);
    }
    return caller.update;
}

/** A page request: the document lets `limit` exceed 100, which reads as 100. */
export function pageOf(query: { limit: number; cursor?: string }) {
    return {
        limit: Math.min(query.limit, 100),
        ...(query.cursor === undefined ? {} : { cursor: query.cursor }),
    };
}
