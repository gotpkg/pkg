import type { WebhookEventType } from "../db/webhooks";
import { ServerError } from "../errors";

const MAX_URL_LENGTH = 2048;
const LOCAL_HOSTS: Record<string, true> = { localhost: true, "127.0.0.1": true, "[::1]": true };
const EVENT_TYPES: Record<WebhookEventType, true> = {
    "device.enrolled": true,
    "device.enabled": true,
    "reprovision.needed": true,
};

/** The URL unchanged when deliveries may go there: `https:`, or `http:` on this machine only. */
export function webhookUrl(text: string): string {
    const url = text.length <= MAX_URL_LENGTH && URL.canParse(text) ? new URL(text) : null;
    const allowed =
        url !== null &&
        url.username === "" &&
        url.password === "" &&
        (url.protocol === "https:" ||
            (url.protocol === "http:" && Object.hasOwn(LOCAL_HOSTS, url.hostname)));
    if (!allowed) {
        throw new ServerError(
            "webhook.invalid-url",
            "A webhook URL is an https: URL, or an http: URL on localhost, 127.0.0.1 or [::1], without a user name or password, of at most 2048 characters.",
        );
    }
    return text;
}

/** The events when they are a non-empty list of distinct, known event types. */
export function webhookEvents(events: readonly string[]): WebhookEventType[] {
    const valid =
        events.length > 0 &&
        new Set(events).size === events.length &&
        events.every(event => Object.hasOwn(EVENT_TYPES, event));
    if (!valid) {
        throw new ServerError(
            "webhook.invalid-events",
            "List each of device.enrolled, device.enabled and reprovision.needed at most once, and at least one of them.",
        );
    }
    return events as WebhookEventType[];
}
