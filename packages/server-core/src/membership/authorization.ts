import type { ActiveMember } from "../context";
import { ServerError } from "../errors";

export function requireAdministrator(actor: ActiveMember): void {
    if (actor.role !== "administrator") {
        throw new ServerError("auth.forbidden", "Only administrators can do this.");
    }
}

/** How receipts and records name whoever acted. */
export function memberActor(member: ActiveMember): string {
    return `member:${member.memberId}`;
}
