import type { EmailMessage } from "@gotpkg/store-core";

/** The emails the API sends itself; store-core writes the invitation emails. */
export function signInLinkMessage(
    to: string,
    storeName: string,
    url: string,
    minutes: number,
): EmailMessage {
    return message(to, `Sign in to ${storeName}`, [
        `Use this link to sign in to ${storeName}. It works once, for ${minutes} minutes.`,
        url,
        "If you did not ask to sign in, ignore this email. Anyone holding the link can sign in as you until it expires.",
    ]);
}

export function passwordResetMessage(
    to: string,
    storeName: string,
    url: string,
    minutes: number,
): EmailMessage {
    return message(to, `Reset your ${storeName} password`, [
        `Use this link to choose a new password for ${storeName}. It works once, for ${minutes} minutes.`,
        url,
        "Resetting signs you out everywhere. Password sign-in still asks for your authenticator code.",
        "If you did not ask for this, ignore this email.",
    ]);
}

export function recoveryEnrollmentMessage(
    to: string,
    storeName: string,
    url: string,
    minutes: number,
): EmailMessage {
    return message(to, `Set up sign-in for ${storeName} again`, [
        `The operator of ${storeName} reset your sign-in methods. Your passkeys, password and authenticator were removed and you were signed out everywhere.`,
        `Use this link within ${minutes} minutes to sign in and set up a passkey or a password with an authenticator.`,
        url,
    ]);
}

function message(to: string, subject: string, paragraphs: readonly string[]): EmailMessage {
    return {
        to,
        subject,
        text: paragraphs.join("\n\n"),
        html: paragraphs.map(paragraph => `<p>${linkify(escapeHtml(paragraph))}</p>`).join("\n"),
    };
}

function linkify(escaped: string): string {
    return /^https?:\/\/\S+$/.test(escaped) ? `<a href="${escaped}">${escaped}</a>` : escaped;
}

function escapeHtml(text: string): string {
    return text
        .replaceAll("&", "&amp;")
        .replaceAll("<", "&lt;")
        .replaceAll(">", "&gt;")
        .replaceAll('"', "&quot;")
        .replaceAll("'", "&#39;");
}
