import type { EmailSender } from "@gotpkg/store-core";

/**
 * Email for a store at a localhost origin, the only configuration that may omit Resend: messages,
 * including their sign-in links, go to the developer's terminal.
 */
export const developmentEmailSender: EmailSender = {
    async send(message) {
        console.log(`\n--- Email to ${message.to}: ${message.subject}\n${message.text}\n---\n`);
    },
};
