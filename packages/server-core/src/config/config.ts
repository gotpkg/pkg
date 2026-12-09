import { normalizeEmail } from "../membership/email";
import {
    crossFieldIssues,
    type Environment,
    environmentSchema,
    type OptionalVariable,
    trustedProxies,
} from "./environment";
import { defaultLimits, type ServerLimits } from "./limits";
import { canonicalOrigin } from "./origin";

export { defaultLimits, type ServerLimits } from "./limits";

export type Runtime = "workers" | "node";
export type StorageKind = "r2" | "filesystem" | "s3";

/** Safe to show anyone, including before sign-in (`GET /api/server`). */
export interface PublicServerConfig {
    /** Canonical origin: the passkey RP ID host, OAuth issuer base and every link's base. */
    readonly origin: string;
    /** The pkg app's identity: the APNs topic and the team update credentials are bound to. */
    readonly pkgApp: { readonly teamId: string; readonly bundleId: string };
    readonly storage: StorageKind;
    readonly protocolVersions: readonly number[];
    readonly updateProtocolVersions: readonly number[];
    /** How many devices each member may enroll. */
    readonly deviceLimit: number;
}

export interface PrivateServerConfig {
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
    /** The App Store Connect API key that registers devices and generates profiles; null without one. */
    readonly appStoreConnect: {
        readonly issuerId: string;
        readonly keyId: string;
        /** PEM (PKCS #8) of the .p8 file. */
        readonly privateKey: string;
    } | null;
    /** What signs enrollment profiles; null to serve them unsigned. */
    readonly profileSigning: {
        /** PEM certificates, the signing certificate first. */
        readonly certificateChain: string;
        /** PEM (PKCS #8). */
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

export interface ServerConfig {
    readonly public: PublicServerConfig;
    readonly private: PrivateServerConfig;
    /** Null on Workers. */
    readonly node: NodeConfig | null;
    readonly limits: ServerLimits;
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
            `The server's configuration is not valid:\n${issues
                .map(issue => `- ${issue.variable}: ${issue.message}`)
                .join("\n")}`,
        );
        this.name = "ConfigError";
        this.issues = issues;
    }
}

/**
 * Validates the server's environment variables; the same names on Workers and Node. Limits are
 * not read from the environment: harnesses and tests pass lower ones in `limits`.
 */
export function parseServerConfig(
    variables: Readonly<Record<string, string | undefined>>,
    runtime: Runtime,
    limits: Partial<ServerLimits> = {},
): ServerConfig {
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

function buildConfig(
    environment: Environment,
    runtime: Runtime,
    limits: ServerLimits,
): ServerConfig {
    const defaultStorage = runtime === "workers" ? "r2" : "filesystem";
    const value = (name: OptionalVariable) => environment[name] ?? "";
    return {
        public: {
            origin: canonicalOrigin(environment.PKG_SERVER_ORIGIN) ?? "",
            pkgApp: {
                teamId: environment.PKG_SERVER_PKG_TEAM_ID,
                bundleId: environment.PKG_SERVER_PKG_BUNDLE_ID ?? "dev.gotpkg.pkg",
            },
            storage: (environment.PKG_SERVER_STORAGE ?? defaultStorage) as StorageKind,
            protocolVersions: [1],
            updateProtocolVersions: [1],
            deviceLimit:
                environment.PKG_SERVER_DEVICE_LIMIT === undefined
                    ? 5
                    : Number(environment.PKG_SERVER_DEVICE_LIMIT),
        },
        private: {
            authSecret: environment.PKG_SERVER_AUTH_SECRET,
            adminEmail: normalizeEmail(environment.PKG_SERVER_ADMIN_EMAIL),
            email:
                environment.PKG_SERVER_EMAIL_FROM === undefined
                    ? null
                    : {
                          from: environment.PKG_SERVER_EMAIL_FROM,
                          resendApiKey:
                              runtime === "node" ? value("PKG_SERVER_RESEND_API_KEY") : null,
                      },
            apns:
                environment.PKG_SERVER_APNS_KEY_ID === undefined
                    ? null
                    : {
                          keyId: value("PKG_SERVER_APNS_KEY_ID"),
                          teamId: value("PKG_SERVER_APNS_TEAM_ID"),
                          privateKey: pem(value("PKG_SERVER_APNS_PRIVATE_KEY")),
                      },
            appStoreConnect:
                environment.PKG_SERVER_APP_STORE_CONNECT_KEY_ID === undefined
                    ? null
                    : {
                          issuerId: value("PKG_SERVER_APP_STORE_CONNECT_ISSUER_ID"),
                          keyId: value("PKG_SERVER_APP_STORE_CONNECT_KEY_ID"),
                          privateKey: pem(value("PKG_SERVER_APP_STORE_CONNECT_PRIVATE_KEY")),
                      },
            profileSigning:
                environment.PKG_SERVER_PROFILE_SIGNING_KEY === undefined
                    ? null
                    : {
                          certificateChain: pem(value("PKG_SERVER_PROFILE_SIGNING_CERTIFICATE")),
                          privateKey: pem(value("PKG_SERVER_PROFILE_SIGNING_KEY")),
                      },
            s3:
                environment.PKG_SERVER_STORAGE === "s3"
                    ? {
                          endpoint: value("PKG_SERVER_S3_ENDPOINT"),
                          bucket: value("PKG_SERVER_S3_BUCKET"),
                          region: value("PKG_SERVER_S3_REGION"),
                          accessKeyId: value("PKG_SERVER_S3_ACCESS_KEY_ID"),
                          secretAccessKey: value("PKG_SERVER_S3_SECRET_ACCESS_KEY"),
                      }
                    : null,
        },
        node:
            runtime === "node"
                ? {
                      dataDir: value("PKG_SERVER_DATA_DIR"),
                      port: environment.PORT === undefined ? 3000 : Number(environment.PORT),
                      trustedProxies: trustedProxies(environment),
                  }
                : null,
        limits,
    };
}

/** Single-line environments carry a PEM's newlines as `\n`. */
function pem(value: string): string {
    return value.replaceAll("\\n", "\n");
}
