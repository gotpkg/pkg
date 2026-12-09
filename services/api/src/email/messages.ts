import type { EmailMessage } from "@gotpkg/server-core";

/** The emails the API sends itself; server-core writes the invitation emails. */
export function signInLinkMessage(to: string, url: string, minutes: number): EmailMessage {
    return message(to, "Sign in to pkg", [
        `Use this link to sign in to pkg. It works once, for ${minutes} minutes.`,
        url,
        "If you did not ask to sign in, ignore this email. Anyone holding the link can sign in as you until it expires.",
    ]);
}

export function passwordResetMessage(to: string, url: string, minutes: number): EmailMessage {
    return message(to, "Reset your pkg password", [
        `Use this link to choose a new password for pkg. It works once, for ${minutes} minutes.`,
        url,
        "Resetting signs you out everywhere. Password sign-in still asks for your authenticator code.",
        "If you did not ask for this, ignore this email.",
    ]);
}

export function recoveryEnrollmentMessage(to: string, url: string, minutes: number): EmailMessage {
    return message(to, "Set up sign-in for pkg again", [
        "An administrator reset your pkg sign-in methods. Your passkeys, password and authenticator were removed and you were signed out everywhere.",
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
