import { cloudflareEmailSender } from "@gotpkg/store-api";
import type { EmailSender, StoreConfig } from "@gotpkg/store-core";

/**
 * The Worker's email: Cloudflare Email Service's `send_email` binding, from the operator's sender.
 * Imported as `#email-sender`, which `vite dev` and the end-to-end build replace (vite.config.ts);
 * production builds contain only this module.
 */
export function createEmailSender(config: StoreConfig, binding: SendEmail): EmailSender {
    if (config.private.email === null) {
        throw new Error(
            "Set STORE_EMAIL_FROM: the store sends invitations and sign-in links from it through Cloudflare Email Service.",
        );
    }
    return cloudflareEmailSender({ binding, from: config.private.email.from });
}
