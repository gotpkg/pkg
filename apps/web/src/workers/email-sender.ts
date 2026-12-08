import { resendEmailSender } from "@gotpkg/store-api";
import type { EmailSender, StoreConfig } from "@gotpkg/store-core";

/**
 * The Worker's email: Resend, with the operator's key and sender. Imported as `#email-sender`,
 * which `vite dev` and the end-to-end build replace (vite.config.ts); production builds contain
 * only this module.
 */
export function createEmailSender(config: StoreConfig): EmailSender {
    if (config.private.email === null) {
        throw new Error(
            "Set STORE_RESEND_API_KEY and STORE_EMAIL_FROM: the store sends invitations and sign-in links through Resend.",
        );
    }
    return resendEmailSender({
        apiKey: config.private.email.resendApiKey,
        from: config.private.email.from,
    });
}
