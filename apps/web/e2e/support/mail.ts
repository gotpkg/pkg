import type { EmailMessage } from "@gotpkg/store-core";
import { expect } from "@playwright/test";

import { type Harness, mailboxUrl } from "./stores";

async function messagesTo(harness: Harness, to: string): Promise<EmailMessage[]> {
    const response = await fetch(`${mailboxUrl(harness)}?${new URLSearchParams({ to })}`);
    return (await response.json()) as EmailMessage[];
}

/** Every message sent to `to` so far, for counting before an action. */
export async function mailCount(harness: Harness, to: string): Promise<number> {
    return (await messagesTo(harness, to)).length;
}

/** Waits for message number `index` (from 0) to `to` and returns it. */
export async function waitForMail(
    harness: Harness,
    to: string,
    index: number,
): Promise<EmailMessage> {
    let message: EmailMessage | undefined;
    await expect
        .poll(
            async () => {
                message = (await messagesTo(harness, to))[index];
                return message !== undefined;
            },
            { message: `email ${index + 1} to ${to}`, timeout: 15_000 },
        )
        .toBe(true);
    return message!;
}

/** The first link to a page of `origin` in a message's text (the store's bare origin is not one). */
export function linkIn(message: EmailMessage, origin: string): string {
    const link = message.text
        .match(/https?:\/\/\S+/g)
        ?.map(url => url.replace(/[.,;)]+$/, ""))
        .find(url => url.startsWith(`${origin}/`));
    if (link === undefined) {
        throw new Error(`No ${origin} link in "${message.subject}"`);
    }
    return link;
}
