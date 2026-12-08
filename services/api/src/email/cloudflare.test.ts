import type { EmailMessage } from "@gotpkg/store-core";

import { describe, expect, it } from "vitest";

import { cloudflareEmailSender, type EmailServiceBinding } from "./cloudflare";
import { EmailDeliveryError } from "./delivery-error";

const message: EmailMessage = {
    to: "sam@example.com",
    subject: "Join Example Apps",
    text: "Open https://store.example.com/join#token=secret-token",
    html: '<a href="https://store.example.com/join#token=secret-token">Join</a>',
};

/** A `send_email` binding that records what it was asked to send, or fails as told. */
function fakeBinding(fail?: unknown) {
    const sent: unknown[] = [];
    const binding: EmailServiceBinding = {
        async send(builder) {
            sent.push(builder);
            if (fail !== undefined) throw fail;
            return { messageId: "message-1" };
        },
    };
    return { binding, sent };
}

function failure(code: string): Error {
    return Object.assign(new Error(`${code}: could not send to sam@example.com, ${message.text}`), {
        code,
    });
}

async function rejection(sending: Promise<void>): Promise<EmailDeliveryError> {
    const error: unknown = await sending.then(
        () => null,
        (caught: unknown) => caught,
    );
    expect(error).toBeInstanceOf(EmailDeliveryError);
    return error as EmailDeliveryError;
}

describe("cloudflareEmailSender", () => {
    it("sends from the named sender to the member, with both bodies", async () => {
        const { binding, sent } = fakeBinding();
        await cloudflareEmailSender({ binding, from: "Example Apps <store@example.com>" }).send(
            message,
        );
        expect(sent).toEqual([
            {
                from: { name: "Example Apps", email: "store@example.com" },
                to: "sam@example.com",
                subject: message.subject,
                text: message.text,
                html: message.html,
            },
        ]);
    });

    it("sends from a bare sender address as it is", async () => {
        const { binding, sent } = fakeBinding();
        await cloudflareEmailSender({ binding, from: "store@example.com" }).send(message);
        expect(sent).toEqual([expect.objectContaining({ from: "store@example.com" })]);
    });

    it("reports the provider's code, and never the message or its link", async () => {
        const { binding } = fakeBinding(failure("E_DAILY_LIMIT_EXCEEDED"));
        const error = await rejection(
            cloudflareEmailSender({ binding, from: "store@example.com" }).send(message),
        );
        expect(error.reason).toBe("E_DAILY_LIMIT_EXCEEDED");
        expect(error.message).toBe(
            "Cloudflare Email Service did not accept the message: E_DAILY_LIMIT_EXCEEDED",
        );
    });

    it("reports a message the binding refused to take by its error's name", async () => {
        const { binding } = fakeBinding(new TypeError(`Invalid recipient: ${message.text}`));
        const error = await rejection(
            cloudflareEmailSender({ binding, from: "store@example.com" }).send(message),
        );
        expect(error.reason).toBe("TypeError");
        expect(error.message).not.toContain("secret-token");
    });
});
