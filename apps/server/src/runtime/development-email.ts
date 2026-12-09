import type { EmailSender } from "@gotpkg/server-core";

/**
 * Email for a server at a localhost origin, the only configuration that may omit Resend: messages,
 * including their sign-in links, go to the developer's terminal.
 */
export const developmentEmailSender: EmailSender = {
    async send(message) {
        console.log(`\n--- Email to ${message.to}: ${message.subject}\n${message.text}\n---\n`);
    },
};
