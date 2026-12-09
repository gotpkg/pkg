import type { ServerContext } from "./context";
import { auditReceipts } from "./db/membership";
import type { AtomicStatement } from "./ports";
import { newId } from "./tokens";

export interface AuditEntry {
    readonly action: string;
    readonly actor: string;
    readonly subject: string;
    readonly details?: Record<string, unknown>;
}

/** Records an administrative change in the same atomic unit as the change itself. */
export function auditStatement(context: ServerContext, entry: AuditEntry): AtomicStatement {
    return context.persistence.db.insert(auditReceipts).values({
        id: newId(context.random, "aud"),
        action: entry.action,
        actor: entry.actor,
        subject: entry.subject,
        details: entry.details ?? {},
        createdAt: context.clock.now(),
    });
}
