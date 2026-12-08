import type { PublicStoreConfig } from "../config/config";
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
    store: PublicStoreConfig,
    to: string,
    url: string,
    purpose: InvitationPurpose,
): EmailMessage {
    const subject =
        purpose === "invitation" ? `You're invited to ${store.name}` : `Sign in to ${store.name}`;
    const opening =
        purpose === "invitation"
            ? `You've been invited to ${store.name}, a private app store at ${store.origin}.`
            : `Here is your link to join ${store.name} at ${store.origin}.`;
    const validity =
        purpose === "invitation"
            ? "The link works once, only for this address, for 7 days."
            : "The link works once, only for this address, for 10 minutes.";
    const paragraphs = [
        opening,
        `Open this link to create your account: ${url}`,
        validity,
        "Installing apps from the store also needs your iPhone to be registered with the store operator's Apple developer account. Joining does not register a device; ask the operator to add it.",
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
