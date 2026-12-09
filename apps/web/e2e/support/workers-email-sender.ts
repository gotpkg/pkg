import type { EmailSender } from "@gotpkg/server-core";

import { sinkEmailSender } from "./sink-email-sender";

/**
 * `#email-sender` in the end-to-end Worker build (`PKG_SERVER_WEB_BUILD=e2e`): every message goes
 * to the suite's mail sink, whose mailbox URL the build reads from `VITE_E2E_MAIL_SINK`.
 */
export function createEmailSender(): EmailSender {
    const mailbox: unknown = import.meta.env.VITE_E2E_MAIL_SINK;
    if (typeof mailbox !== "string" || mailbox === "") {
        throw new Error(
            "Build with VITE_E2E_MAIL_SINK set to the end-to-end mail sink's mailbox URL",
        );
    }
    return sinkEmailSender(mailbox);
}
