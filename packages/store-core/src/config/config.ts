import { normalizeEmail } from "../membership/email";
import {
    crossFieldIssues,
    type Environment,
    environmentSchema,
    type OptionalVariable,
    trustedProxies,
} from "./environment";
import { defaultLimits, type StoreLimits } from "./limits";
import { canonicalOrigin } from "./origin";

export { defaultLimits, type StoreLimits } from "./limits";

export type Runtime = "workers" | "node";
export type StorageKind = "r2" | "filesystem" | "s3";

/** Safe to show anyone, including before sign-in (`GET /api/store`). */
export interface PublicStoreConfig {
    /** Canonical origin: the passkey RP ID host, OAuth issuer base and every link's base. */
    readonly origin: string;
    readonly name: string;
    /** The pkg app's identity: the APNs topic and the team update credentials are bound to. */
    readonly pkgApp: { readonly teamId: string; readonly bundleId: string };
    readonly storage: StorageKind;
    readonly protocolVersions: readonly number[];
    readonly updateProtocolVersions: readonly number[];
}

export interface PrivateStoreConfig {
    readonly authSecret: string;
    /** The bootstrap administrator's address, normalized. */
    readonly adminEmail: string;
    /** Null only for local development, where the harness provides its own sender. */
    readonly email: {
        /** `Name <address>` or an address. */
        readonly from: string;
        /** Node's Resend key; null on Workers, which sends through Cloudflare Email Service. */
        readonly resendApiKey: string | null;
    } | null;
    readonly apns: {
        readonly keyId: string;
        readonly teamId: string;
        readonly privateKey: string;
    } | null;
    readonly s3: {
        readonly endpoint: string;
        readonly bucket: string;
        readonly region: string;
        readonly accessKeyId: string;
        readonly secretAccessKey: string;
    } | null;
}

export interface NodeConfig {
    readonly dataDir: string;
    readonly port: number;
    /** Addresses or CIDR ranges whose X-Forwarded-* headers are trusted; empty trusts none. */
    readonly trustedProxies: readonly string[];
}

export interface StoreConfig {
    readonly public: PublicStoreConfig;
    readonly private: PrivateStoreConfig;
    /** Null on Workers. */
    readonly node: NodeConfig | null;
    readonly limits: StoreLimits;
}

export interface ConfigIssue {
    readonly variable: string;
    readonly message: string;
}

/** Every configuration problem at once. Messages name variables, never their values. */
export class ConfigError extends Error {
    readonly issues: readonly ConfigIssue[];

    constructor(issues: readonly ConfigIssue[]) {
        super(
            `The store's configuration is not valid:\n${issues
                .map(issue => `- ${issue.variable}: ${issue.message}`)
                .join("\n")}`,
        );
        this.name = "ConfigError";
        this.issues = issues;
    }
}

/**
 * Validates the store's environment variables; the same names on Workers and Node. Limits are
 * not read from the environment: harnesses and tests pass lower ones in `limits`.
 */
export function parseStoreConfig(
    variables: Readonly<Record<string, string | undefined>>,
    runtime: Runtime,
    limits: Partial<StoreLimits> = {},
): StoreConfig {
    const parsed = environmentSchema.safeParse(variables);
    const issues: ConfigIssue[] = parsed.success
        ? []
        : parsed.error.issues.map(issue => ({
              variable: String(issue.path[0]),
              message: issue.message,
          }));
    const environment = parsed.success ? parsed.data : null;
    if (environment) issues.push(...crossFieldIssues(environment, runtime));
    if (!environment || issues.length > 0) throw new ConfigError(issues);
    return buildConfig(environment, runtime, { ...defaultLimits, ...limits });
}

function buildConfig(environment: Environment, runtime: Runtime, limits: StoreLimits): StoreConfig {
    const defaultStorage = runtime === "workers" ? "r2" : "filesystem";
    const value = (name: OptionalVariable) => environment[name] ?? "";
    return {
        public: {
            origin: canonicalOrigin(environment.STORE_ORIGIN) ?? "",
            name: environment.STORE_NAME,
            pkgApp: {
                teamId: environment.STORE_PKG_TEAM_ID,
                bundleId: environment.STORE_PKG_BUNDLE_ID ?? "dev.gotpkg.store",
            },
            storage: (environment.STORE_STORAGE ?? defaultStorage) as StorageKind,
            protocolVersions: [1],
            updateProtocolVersions: [1],
        },
        private: {
            authSecret: environment.STORE_AUTH_SECRET,
            adminEmail: normalizeEmail(environment.STORE_ADMIN_EMAIL),
            email:
                environment.STORE_EMAIL_FROM === undefined
                    ? null
                    : {
                          from: environment.STORE_EMAIL_FROM,
                          resendApiKey: runtime === "node" ? value("STORE_RESEND_API_KEY") : null,
                      },
            apns:
                environment.STORE_APNS_KEY_ID === undefined
                    ? null
                    : {
                          keyId: value("STORE_APNS_KEY_ID"),
                          teamId: value("STORE_APNS_TEAM_ID"),
                          // Single-line environments carry the PEM's newlines as `\n`.
                          privateKey: value("STORE_APNS_PRIVATE_KEY").replaceAll("\\n", "\n"),
                      },
            s3:
                environment.STORE_STORAGE === "s3"
                    ? {
                          endpoint: value("STORE_S3_ENDPOINT"),
                          bucket: value("STORE_S3_BUCKET"),
                          region: value("STORE_S3_REGION"),
                          accessKeyId: value("STORE_S3_ACCESS_KEY_ID"),
                          secretAccessKey: value("STORE_S3_SECRET_ACCESS_KEY"),
                      }
                    : null,
        },
        node:
            runtime === "node"
                ? {
                      dataDir: value("STORE_DATA_DIR"),
                      port: environment.PORT === undefined ? 3000 : Number(environment.PORT),
                      trustedProxies: trustedProxies(environment),
                  }
                : null,
        limits,
    };
}
