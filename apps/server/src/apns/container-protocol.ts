import { z } from "zod";

/**
 * The private wire contract between the Worker and the APNs Container, which runs this package's
 * sender on Workers deployments.
 *
 * `POST /v1/deliveries` with `Authorization: Bearer <PKG_SERVER_APNS_SENDER_SECRET>` and a JSON
 * body `{ "deliveries": PushDelivery[] }` (1 to {@link MAX_DELIVERIES_PER_REQUEST}) answers 200
 * `{ "results": PushDeliveryResult[] }`, one result per delivery. Any other answer means no
 * delivery was attempted: 401 for a missing or wrong secret, 400 for a body that is not exactly
 * this shape, 413 for a body over {@link MAX_REQUEST_BYTES}, 415 for a non-JSON body. `GET
 * /health` answers 200 without credentials.
 *
 * The Container takes no upstream URL and builds no payload of its own: it sends server-core's
 * generic alert, with the build's details sealed for the recipient when its subscription has a
 * content key, to Apple's endpoint for each delivery's environment, and only for the topic it was
 * configured with.
 */
export const DELIVERIES_PATH = "/v1/deliveries";
export const HEALTH_PATH = "/health";
export const MAX_DELIVERIES_PER_REQUEST = 100;
export const MAX_REQUEST_BYTES = 256 * 1024;

const opaqueId = z.string().regex(/^[\w.-]{1,64}$/);

const pushPayload = z.strictObject({
    aps: z.strictObject({
        alert: z.strictObject({ title: z.string().max(200), body: z.string().max(500) }),
        sound: z.literal("default"),
        "mutable-content": z.literal(1).optional(),
    }),
    pkg: z.strictObject({
        origin: z.url({ protocol: /^https$/ }).max(256),
        app: opaqueId,
        artifact: opaqueId,
        // The sealed details: name, version, build and a line of notes, well under 2 KB.
        sealed: z.base64().max(2048).optional(),
    }),
});

export const deliveriesRequest = z.strictObject({
    deliveries: z
        .array(
            z.strictObject({
                id: z.string().min(1).max(128),
                token: z.string().max(512),
                environment: z.enum(["development", "production"]),
                topic: z.string().max(255),
                payload: pushPayload,
            }),
        )
        .min(1)
        .max(MAX_DELIVERIES_PER_REQUEST),
});

export const deliveriesResponse = z.strictObject({
    results: z.array(
        z.discriminatedUnion("outcome", [
            z.strictObject({ id: z.string(), outcome: z.literal("accepted") }),
            z.strictObject({
                id: z.string(),
                outcome: z.enum(["retryable", "token-invalid", "permanent"]),
                reason: z.string(),
            }),
        ]),
    ),
});
