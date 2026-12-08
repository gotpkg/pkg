import type { EmailSender } from "@gotpkg/store-core";

import { EmailDeliveryError } from "./delivery-error";
import { parseSender } from "./sender";

type EmailServiceAddress = string | { name: string; email: string };

/**
 * What the store uses of a Worker's `send_email` binding (`SendEmail`), stated here so that Node,
 * which imports this package without Workers' types, can type-check it.
 */
export interface EmailServiceBinding {
    send(message: {
        from: EmailServiceAddress;
        to: string;
        subject: string;
        text: string;
        html: string;
    }): Promise<unknown>;
}

export type CloudflareEmailOptions = {
    /** The Worker's `send_email` binding, allowed to send from `from`'s address. */
    binding: EmailServiceBinding;
    /** The sender, such as `pkg store <store@example.com>`, or a bare address. */
    from: string;
};

/** Sends mail through Cloudflare Email Service's `send_email` binding, on Workers. */
export function cloudflareEmailSender({ binding, from }: CloudflareEmailOptions): EmailSender {
    const sender = emailServiceSender(from);
    return {
        async send(message) {
            try {
                await binding.send({
                    from: sender,
                    to: message.to,
                    subject: message.subject,
                    text: message.text,
                    html: message.html,
                });
            } catch (error) {
                throw new EmailDeliveryError("Cloudflare Email Service", failureReason(error));
            }
        },
    };
}

/**
 * `Name <address>` as Email Service's `{ name, email }`, a bare address as itself. A sender without
 * a valid address goes as written, for Email Service to refuse; the deploy refuses it earlier.
 */
function emailServiceSender(from: string): EmailServiceAddress {
    const sender = parseSender(from);
    if (sender === null) return from;
    return sender.name === null ? sender.address : { name: sender.name, email: sender.address };
}

// The error's text may repeat the message or its link: report Email Service's code, or for a
// message the binding refused to take, the kind of error.
function failureReason(error: unknown): string {
    if (typeof error === "object" && error !== null && "code" in error) {
        if (typeof error.code === "string") return error.code;
    }
    return error instanceof Error ? error.name : "unknown_error";
}
