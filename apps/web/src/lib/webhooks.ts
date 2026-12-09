import type { WebhookTestResult } from "../api/generated";
import type { Outcome } from "./devices";
import { hasProblemCode, isMalformedAt, problemMessage } from "./problems";

/** The events an endpoint can receive, as the add and edit forms offer them. */
export const WEBHOOK_EVENTS = [
    {
        type: "device.enrolled",
        description: "A member enrolled a device, or an administrator recorded one.",
    },
    { type: "device.enabled", description: "Apple enabled a device." },
    {
        type: "reprovision.needed",
        description:
            "An enabled device is missing from current builds; pkg server resign acts on it.",
    },
] as const;

/** Why creating or changing an endpoint failed, tied to the field the administrator should change. */
export function webhookRefusal(problem: unknown): {
    field: "url" | "events" | null;
    message: string;
} {
    if (hasProblemCode(problem, "webhook.invalid-url") || isMalformedAt(problem, "url")) {
        return {
            field: "url",
            message:
                "Enter an https: URL, or an http: URL on localhost, 127.0.0.1 or [::1] for local development.",
        };
    }
    if (hasProblemCode(problem, "webhook.invalid-events") || isMalformedAt(problem, "events")) {
        return { field: "events", message: "Choose at least one of the events listed." };
    }
    if (hasProblemCode(problem, "webhook.limit-reached")) {
        return {
            field: null,
            message:
                "This server already has as many webhook endpoints as it allows. Delete one to add another.",
        };
    }
    return { field: null, message: problemMessage(problem) };
}

/** What a test delivery came to, as the endpoint answered it. */
export function testDeliveryOutcome(result: WebhookTestResult): Outcome {
    if (result.delivered) {
        const answer = result.status === null ? "" : ` The endpoint answered ${result.status}.`;
        return { tone: "success", message: `The test was delivered.${answer}` };
    }
    const why =
        result.status !== null
            ? `The endpoint answered ${result.status}.`
            : result.error === null
              ? "No answer arrived."
              : `${result.error.replace(/[.!?]$/, "")}.`;
    return { tone: "danger", message: `The test wasn’t delivered. ${why}` };
}
