import { resendEmailSender } from "@gotpkg/store-api";
import type { EmailSender, StoreConfig } from "@gotpkg/store-core";

/**
 * `vite dev`'s email: Resend when configured, otherwise each message's text in the terminal, so a
 * local store can be joined without an email provider. Never part of a build.
 */
export function createEmailSender(config: StoreConfig): EmailSender {
    if (config.private.email !== null) {
        return resendEmailSender({
            apiKey: config.private.email.resendApiKey,
            from: config.private.email.from,
        });
    }
    return {
        async send(message) {
            console.log(`\nEmail to ${message.to}: ${message.subject}\n\n${message.text}\n`);
        },
    };
}
