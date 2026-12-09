import type { EmailSender } from "@gotpkg/server-core";

/**
 * `vite dev`'s email: each message's text in the terminal, so a local server can be joined without
 * an email provider. Never part of a build.
 */
export function createEmailSender(): EmailSender {
    return {
        async send(message) {
            console.log(`\nEmail to ${message.to}: ${message.subject}\n\n${message.text}\n`);
        },
    };
}
