import { cloudflareEmailSender } from "@gotpkg/server-api";
import type { EmailSender, ServerConfig } from "@gotpkg/server-core";

/**
 * The Worker's email: Cloudflare Email Service's `send_email` binding, from the operator's sender.
 * Imported as `#email-sender`, which `vite dev` and the end-to-end build replace (vite.config.ts);
 * production builds contain only this module.
 */
export function createEmailSender(config: ServerConfig, binding: SendEmail): EmailSender {
    if (config.private.email === null) {
        throw new Error(
            "Set PKG_SERVER_EMAIL_FROM: the server sends invitations and sign-in links from it through Cloudflare Email Service.",
        );
    }
    return cloudflareEmailSender({ binding, from: config.private.email.from });
}
