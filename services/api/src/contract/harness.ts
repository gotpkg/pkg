import type { ServerContext, ServerLimits } from "@gotpkg/server-core";
import type {
    FakeAppleDeveloper,
    ManualClock,
    RecordingEmailSender,
    ScriptedNotificationDelivery,
    ScriptedWebhookTransport,
} from "@gotpkg/server-core/testing";

/** What the suite hands a harness factory for each fresh server. */
export interface ContractSetup {
    /** The server's environment variables, the same names on every runtime. */
    readonly variables: Readonly<Record<string, string>>;
    /** Lowered limits for the cases that need them. */
    readonly limits: Partial<ServerLimits>;
    /** Where the server's clock starts. */
    readonly now: Date;
    /** Pass to `createServerApp`'s `updateRateLimit`. */
    readonly updateRateLimit: { readonly windowMs: number; readonly max: number };
    /** Whether the server has an App Store Connect key, which `apple` then stands in for. */
    readonly appleConfigured: boolean;
}

/**
 * One empty server on a runtime's own adapters: D1 and R2 in workerd, SQLite and a directory or an
 * S3 bucket on Node. `clock`, `email`, `notifications`, `apple` and `webhooks` are the instances
 * inside `context`; `context.apple` is null unless the setup configured App Store Connect.
 */
export interface ContractHarness {
    readonly context: ServerContext;
    /**
     * The server as clients reach it. The harness sets its client-address header from the
     * suite's `x-test-client-address` header (removing it), or a fixed address without one.
     */
    fetch(request: Request): Promise<Response>;
    readonly clock: ManualClock;
    readonly email: RecordingEmailSender;
    readonly notifications: ScriptedNotificationDelivery;
    readonly apple: FakeAppleDeveloper;
    readonly webhooks: ScriptedWebhookTransport;
    dispose(): Promise<void>;
}

export type HarnessFactory = (setup: ContractSetup) => Promise<ContractHarness>;

/** The server every case starts from. Origins and addresses are made up. */
export const PKG_SERVER_ORIGIN = "https://server.test";
export const ADMIN_EMAIL = "admin@server.test";
export const PKG_TEAM_ID = "PKGTEAM123";
export const PKG_BUNDLE_ID = "dev.gotpkg.pkg";

export const PKG_SERVER_VARIABLES: Readonly<Record<string, string>> = {
    PKG_SERVER_ORIGIN,
    PKG_SERVER_PKG_TEAM_ID: PKG_TEAM_ID,
    PKG_SERVER_PKG_BUNDLE_ID: PKG_BUNDLE_ID,
    PKG_SERVER_AUTH_SECRET: "contract-suite-secret-0123456789abcdefghij",
    PKG_SERVER_ADMIN_EMAIL: ADMIN_EMAIL,
    PKG_SERVER_RESEND_API_KEY: "re_contract_suite",
    PKG_SERVER_EMAIL_FROM: "Test Server <pkg@server.test>",
    PKG_SERVER_APNS_KEY_ID: "KEY1234567",
    PKG_SERVER_APNS_TEAM_ID: PKG_TEAM_ID,
    PKG_SERVER_APNS_PRIVATE_KEY:
        "-----BEGIN PRIVATE KEY-----\\nMIGTAgEAMBMGByqGSM49AgEGCCqGSM49AwEHBHkwdwIBAQQg\\n-----END PRIVATE KEY-----",
};

const MiB = 1024 * 1024;

/**
 * Limits low enough to reach every boundary with small fixtures. R2 and S3 refuse multipart
 * parts under 5 MiB but the last, so multi-part cases size their files from `uploadPartBytes`.
 */
export const CONTRACT_LIMITS: Partial<ServerLimits> = {
    uploadPartBytes: 5 * MiB,
    ipaMaxBytes: 12 * MiB,
};
