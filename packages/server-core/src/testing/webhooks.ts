import type { WebhookRequest, WebhookResponse, WebhookTransport } from "../ports";

/** Answers every POST with `respond`, 204 by default, and records each request. */
export class ScriptedWebhookTransport implements WebhookTransport {
    readonly requests: WebhookRequest[] = [];
    respond: (request: WebhookRequest) => WebhookResponse = () => ({ status: 204 });

    async post(request: WebhookRequest): Promise<WebhookResponse> {
        this.requests.push(request);
        return this.respond(request);
    }
}
