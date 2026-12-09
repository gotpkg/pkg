import type { EmailSender } from "@gotpkg/server-core";

/** Delivers each message to the end-to-end suite's mail sink instead of an email provider. */
export function sinkEmailSender(mailboxUrl: string): EmailSender {
    return {
        async send(message) {
            const response = await fetch(mailboxUrl, {
                method: "POST",
                headers: { "content-type": "application/json" },
                body: JSON.stringify(message),
            });
            if (!response.ok) {
                throw new Error(`The mail sink refused a message (${response.status})`);
            }
        },
    };
}
