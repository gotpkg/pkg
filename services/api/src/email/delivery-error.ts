/**
 * The email provider did not accept a message. Its text names the provider and its error code or
 * status only, never the message, which may hold a link, so it is safe to log.
 */
export class EmailDeliveryError extends Error {
    override name = "EmailDeliveryError";

    constructor(
        readonly provider: string,
        readonly reason: string,
    ) {
        super(`${provider} did not accept the message: ${reason}`);
    }
}
