import { and, eq } from "drizzle-orm";

import type { ServerContext } from "../context";
import { allowList } from "../db/membership";
import type { EmailMessage } from "../ports";
import type { MissingApp } from "./coverage";
import type { HeldDevice } from "./held-devices";

function escapeHtml(text: string): string {
    return text
        .replaceAll("&", "&amp;")
        .replaceAll("<", "&lt;")
        .replaceAll(">", "&gt;")
        .replaceAll('"', "&quot;");
}

/** Tells an administrator that Apple enabled a device the current builds of these apps miss. */
export function reprovisionNeededEmail(
    to: string,
    device: HeldDevice,
    apps: readonly MissingApp[],
): EmailMessage {
    const { member } = device;
    const subject = `${member.name}'s ${device.label} needs re-signed builds`;
    const opening = `Apple enabled ${member.name}'s ${device.label} (${member.email}) on your team, but the current builds of these apps don't include it yet:`;
    const list = apps.map(app => `${app.name} ${app.version} (${app.build})`);
    const closing = `Run \`pkg server resign\` on your Mac to re-sign them with profiles that include the device. Until then, ${member.name} can't install them on it.`;
    const text = [opening, list.map(line => `- ${line}`).join("\n"), closing].join("\n\n");
    const html = [
        `<p>${escapeHtml(opening)}</p>`,
        `<ul>${list.map(line => `<li>${escapeHtml(line)}</li>`).join("")}</ul>`,
        `<p>${escapeHtml(closing)}</p>`,
    ].join("\n");
    return { to, subject, text, html };
}

/**
 * Emails every active administrator once about the device. A failed send is logged with the
 * provider's reason and does not stop the others.
 */
export async function emailAdministrators(
    context: ServerContext,
    device: HeldDevice,
    apps: readonly MissingApp[],
): Promise<void> {
    const administrators = await context.persistence.db
        .select({ email: allowList.email })
        .from(allowList)
        .where(and(eq(allowList.role, "administrator"), eq(allowList.state, "active")));
    for (const { email } of administrators) {
        try {
            await context.email.send(reprovisionNeededEmail(email, device, apps));
        } catch (error) {
            const reason = error instanceof Error ? error.message : String(error);
            console.error(`device registration: administrator email failed: ${reason}`);
        }
    }
}
