import type { ActiveMember, Role } from "../src/context";
import { user } from "../src/db/auth-schema";
import { allowList } from "../src/db/membership";
import type { TestContext } from "./context";

let sequence = 0;

/** An active member, written straight to the database. */
export async function seedMember(
    context: TestContext,
    email: string,
    role: Role = "member",
    name = email.split("@")[0] ?? "Member",
): Promise<ActiveMember> {
    const memberId = `mem_seed${++sequence}`;
    const now = context.clock.now();
    await context.persistence.atomic([
        context.persistence.db.insert(user).values({
            id: memberId,
            name,
            email,
            emailVerified: true,
            createdAt: now,
            updatedAt: now,
        }),
        context.persistence.db
            .insert(allowList)
            .values({ email, role, state: "active", memberId, addedAt: now, updatedAt: now }),
    ]);
    return { memberId, email, name, role };
}

/** The invitation token from the newest email sent to `address`. */
export function tokenFromEmail(context: TestContext, address: string): string {
    const message = context.email.sent.findLast(sent => sent.to === address);
    const token = message?.text.match(/#token=([A-Za-z0-9_-]+)/)?.[1];
    if (!token) throw new Error(`No invitation link was emailed to ${address}.`);
    return token;
}

export function tokenFromUrl(url: string | null): string {
    const token = url?.match(/#token=([A-Za-z0-9_-]+)$/)?.[1];
    if (!token) throw new Error("No invitation link.");
    return token;
}
