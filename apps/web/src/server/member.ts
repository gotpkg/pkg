import type { Me } from "../api/generated";

/**
 * The member a signed-in page belongs to. Only pages a visitor may open without a session see
 * none (src/middleware.ts), so its absence anywhere else is a bug.
 */
export function signedInMember(locals: App.Locals): Me {
    if (locals.member === null) {
        throw new Error("A signed-in page rendered without a member.");
    }
    return locals.member;
}

/** Whether the member administers the server; other members get the not-found page. */
export function isAdministrator(member: Me): boolean {
    return member.role === "administrator";
}
