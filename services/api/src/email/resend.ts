import type { EmailSender } from "@gotpkg/store-core";

export type ResendOptions = {
    apiKey: string;
    /** The sender, such as `pkg store <store@example.com>`. */
    from: string;
    /** Defaults to the global fetch; tests pass their own. */
    fetch?: typeof globalThis.fetch;
};

/** Sends mail through Resend's HTTP API with fetch, the same on Workers and Node. */
export function resendEmailSender({
    apiKey,
    from,
    fetch = globalThis.fetch,
}: ResendOptions): EmailSender {
    return {
        async send(message) {
            const response = await fetch("https://api.resend.com/emails", {
                method: "POST",
                headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
                body: JSON.stringify({
                    from,
                    to: [message.to],
                    subject: message.subject,
                    text: message.text,
                    html: message.html,
                }),
            });
            if (!response.ok) {
                // The reason names Resend's error kind only: the message itself may hold a link.
                throw new EmailDeliveryError(response.status, await errorName(response));
            }
        },
    };
}

/** Resend refused a message. Its text never includes the message, so it is safe to log. */
export class EmailDeliveryError extends Error {
    override name = "EmailDeliveryError";

    constructor(
        readonly status: number,
        readonly reason: string,
    ) {
        super(`Resend refused the message: ${status} ${reason}`);
    }
}

async function errorName(response: Response): Promise<string> {
    try {
        const body: unknown = await response.json();
        if (
            typeof body === "object" &&
            body !== null &&
            "name" in body &&
            typeof body.name === "string"
        ) {
            return body.name;
        }
    } catch {
        // Not JSON: the status alone explains it.
    }
    return "unknown_error";
}
