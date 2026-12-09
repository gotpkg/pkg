import type { IssuedWebhookEndpoint, WebhookEndpoint, WebhookFailure } from "@gotpkg/server-core";

import type {
    WebhookEndpointIssued as WireIssued,
    WebhookEndpoint as WireEndpoint,
    WebhookFailure as WireFailure,
} from "./generated/types.gen";

export function presentWebhookEndpoint(endpoint: WebhookEndpoint): WireEndpoint {
    return {
        ...endpoint,
        events: [...endpoint.events],
        createdAt: endpoint.createdAt.toISOString(),
        updatedAt: endpoint.updatedAt.toISOString(),
    };
}

export function presentIssuedWebhookEndpoint(issued: IssuedWebhookEndpoint): WireIssued {
    return { endpoint: presentWebhookEndpoint(issued.endpoint), secret: issued.secret };
}

export function presentWebhookFailure(failure: WebhookFailure): WireFailure {
    return {
        ...failure,
        createdAt: failure.createdAt.toISOString(),
        updatedAt: failure.updatedAt.toISOString(),
    };
}
