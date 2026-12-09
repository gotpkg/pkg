import type { PublicServerConfig } from "../config/config";
import type { EmailMessage } from "../ports";

export type InvitationPurpose = "invitation" | "sign-in";

function escapeHtml(text: string): string {
    return text
        .replaceAll("&", "&amp;")
        .replaceAll("<", "&lt;")
        .replaceAll(">", "&gt;")
        .replaceAll('"', "&quot;");
}

/**
 * The invitation email: what the person joins, and that installing also needs their iPhone
 * registered with the operator's Apple developer account, which joining does not do.
 */
export function invitationEmail(
    server: PublicServerConfig,
    to: string,
    url: string,
    purpose: InvitationPurpose,
): EmailMessage {
    // A server has no name of its own; its host tells the person which server invited them.
    const host = new URL(server.origin).host;
    const subject =
        purpose === "invitation" ? `You're invited to pkg at ${host}` : "Sign in to pkg";
    const opening =
        purpose === "invitation"
            ? `You've been invited to a pkg server at ${server.origin}, where pkg installs its apps on your iPhone.`
            : `Here is your link to join the pkg server at ${server.origin}.`;
    const validity =
        purpose === "invitation"
            ? "The link works once, only for this address, for 7 days."
            : "The link works once, only for this address, for 10 minutes.";
    const paragraphs = [
        opening,
        `Open this link to create your account: ${url}`,
        validity,
        "Installing apps from the server also needs your iPhone to be registered with the server operator's Apple developer account. Joining does not register a device; ask the operator to add it.",
        "If you didn't expect this email, you can ignore it.",
    ];
    const html = paragraphs
        .map((paragraph, index) =>
            index === 1
                ? `<p><a href="${escapeHtml(url)}">Create your account</a></p>`
                : `<p>${escapeHtml(paragraph)}</p>`,
        )
        .join("\n");
    return { to, subject, text: paragraphs.join("\n\n"), html };
}
