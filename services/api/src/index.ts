// The server's HTTP surface as a module a harness mounts: the web app's Worker on Cloudflare, the
// Node server in Docker. Importing it has no side effects.
export { createServerApp, type ServerAppOptions } from "./app";
export { appStoreConnectClient, configuredAppleDeveloper } from "./apple/app-store-connect";
export { authRevocation } from "./auth/revocation";
export {
    cloudflareEmailSender,
    type CloudflareEmailOptions,
    type EmailServiceBinding,
} from "./email/cloudflare";
export { EmailDeliveryError } from "./email/delivery-error";
export { resendEmailSender, type ResendOptions } from "./email/resend";
export { fetchWebhookTransport } from "./webhooks/transport";
export {
    recoverAccount,
    recoveryCommand,
    type RecoveryOutcome,
    type RecoveryReceipt,
} from "./recovery";
