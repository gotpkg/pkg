import type { StoreContext, StoreLimits } from "@gotpkg/store-core";
import type {
    ManualClock,
    RecordingEmailSender,
    ScriptedNotificationDelivery,
} from "@gotpkg/store-core/testing";

/** What the suite hands a harness factory for each fresh store. */
export interface ContractSetup {
    /** The store's environment variables, the same names on every runtime. */
    readonly variables: Readonly<Record<string, string>>;
    /** Lowered limits for the cases that need them. */
    readonly limits: Partial<StoreLimits>;
    /** Where the store's clock starts. */
    readonly now: Date;
    /** Pass to `createStoreApp`'s `updateRateLimit`. */
    readonly updateRateLimit: { readonly windowMs: number; readonly max: number };
}

/**
 * One empty store on a runtime's own adapters: D1 and R2 in workerd, SQLite and a directory or an
 * S3 bucket on Node. `clock`, `email` and `notifications` are the instances inside `context`.
 */
export interface ContractHarness {
    readonly context: StoreContext;
    /**
     * The store as clients reach it. The harness sets its client-address header from the
     * suite's `x-test-client-address` header (removing it), or a fixed address without one.
     */
    fetch(request: Request): Promise<Response>;
    readonly clock: ManualClock;
    readonly email: RecordingEmailSender;
    readonly notifications: ScriptedNotificationDelivery;
    dispose(): Promise<void>;
}

export type HarnessFactory = (setup: ContractSetup) => Promise<ContractHarness>;

/** The store every case starts from. Origins and addresses are made up. */
export const STORE_ORIGIN = "https://store.test";
export const ADMIN_EMAIL = "admin@store.test";
export const PKG_TEAM_ID = "PKGTEAM123";
export const PKG_BUNDLE_ID = "dev.gotpkg.store";

export const STORE_VARIABLES: Readonly<Record<string, string>> = {
    STORE_ORIGIN,
    STORE_NAME: "Test Store",
    STORE_PKG_TEAM_ID: PKG_TEAM_ID,
    STORE_PKG_BUNDLE_ID: PKG_BUNDLE_ID,
    STORE_AUTH_SECRET: "contract-suite-secret-0123456789abcdefghij",
    STORE_ADMIN_EMAIL: ADMIN_EMAIL,
    STORE_RESEND_API_KEY: "re_contract_suite",
    STORE_EMAIL_FROM: "Test Store <store@store.test>",
    STORE_APNS_KEY_ID: "KEY1234567",
    STORE_APNS_TEAM_ID: PKG_TEAM_ID,
    STORE_APNS_PRIVATE_KEY:
        "-----BEGIN PRIVATE KEY-----\\nMIGTAgEAMBMGByqGSM49AgEGCCqGSM49AwEHBHkwdwIBAQQg\\n-----END PRIVATE KEY-----",
};

const MiB = 1024 * 1024;

/**
 * Limits low enough to reach every boundary with small fixtures. R2 and S3 refuse multipart
 * parts under 5 MiB but the last, so multi-part cases size their files from `uploadPartBytes`.
 */
export const CONTRACT_LIMITS: Partial<StoreLimits> = {
    uploadPartBytes: 5 * MiB,
    ipaMaxBytes: 12 * MiB,
};
