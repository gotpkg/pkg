// The store's HTTP surface as a module a harness mounts: the web app's Worker on Cloudflare, the
// Node server in Docker. Importing it has no side effects.
export { createStoreApp, type StoreAppOptions } from "./app";
export { authRevocation } from "./auth/revocation";
export { EmailDeliveryError, resendEmailSender, type ResendOptions } from "./email/resend";
export {
    recoverAccount,
    recoveryCommand,
    type RecoveryOutcome,
    type RecoveryReceipt,
} from "./recovery";
