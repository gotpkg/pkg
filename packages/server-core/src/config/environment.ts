import { z } from "zod";

import { isValidEmail, normalizeEmail } from "../membership/email";
import type { ConfigIssue, Runtime } from "./config";
import { canonicalOrigin, isLocalDevelopmentOrigin } from "./origin";

// The environment variables both runtimes read, and the rules that span several of them.
const optional = z.preprocess(
    value => (typeof value === "string" && value.trim() === "" ? undefined : value),
    z.string().trim().optional(),
);
const required = (message: string) =>
    z.preprocess(
        value => (typeof value === "string" && value.trim() === "" ? undefined : value),
        z.string({ error: message }).trim(),
    );

const teamIdPattern = /^[A-Z0-9]{10}$/;
const bundleIdPattern = /^[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)+$/;
const addressPattern = /^(\d{1,3}(\.\d{1,3}){3}|[0-9A-Fa-f:]*:[0-9A-Fa-f:.]*)(\/\d{1,3})?$/;

export const environmentSchema = z.object({
    PKG_SERVER_ORIGIN: required(
        "Set the server's https origin, such as https://server.example.com.",
    ).refine(value => canonicalOrigin(value) !== null, {
        error: "Use an https:// origin without a path, such as https://server.example.com. Plain http:// is accepted only for localhost development.",
    }),
    PKG_SERVER_PKG_TEAM_ID: required(
        "Set the Apple team ID that signs pkg, such as ABCDE12345.",
    ).refine(value => teamIdPattern.test(value), {
        error: "Use the 10-character Apple team ID, such as ABCDE12345.",
    }),
    PKG_SERVER_PKG_BUNDLE_ID: optional.refine(
        value => value === undefined || bundleIdPattern.test(value),
        {
            error: "Use a bundle identifier such as dev.gotpkg.pkg.",
        },
    ),
    PKG_SERVER_STORAGE: optional,
    PKG_SERVER_AUTH_SECRET: required("Set a random secret of at least 32 characters.").refine(
        value => value.length >= 32,
        { error: "Use a random secret of at least 32 characters." },
    ),
    PKG_SERVER_ADMIN_EMAIL: required("Set the bootstrap administrator's email address.").refine(
        value => isValidEmail(normalizeEmail(value)),
        { error: "Use a valid email address." },
    ),
    PKG_SERVER_RESEND_API_KEY: optional,
    PKG_SERVER_EMAIL_FROM: optional,
    PKG_SERVER_APNS_KEY_ID: optional,
    PKG_SERVER_APNS_TEAM_ID: optional,
    PKG_SERVER_APNS_PRIVATE_KEY: optional,
    PKG_SERVER_APP_STORE_CONNECT_ISSUER_ID: optional,
    PKG_SERVER_APP_STORE_CONNECT_KEY_ID: optional,
    PKG_SERVER_APP_STORE_CONNECT_PRIVATE_KEY: optional,
    PKG_SERVER_PROFILE_SIGNING_CERTIFICATE: optional,
    PKG_SERVER_PROFILE_SIGNING_KEY: optional,
    PKG_SERVER_DEVICE_LIMIT: optional.refine(
        value =>
            value === undefined ||
            (/^\d+$/.test(value) && Number(value) >= 1 && Number(value) <= 100),
        { error: "Use a whole number from 1 to 100." },
    ),
    PKG_SERVER_S3_ENDPOINT: optional,
    PKG_SERVER_S3_BUCKET: optional,
    PKG_SERVER_S3_REGION: optional,
    PKG_SERVER_S3_ACCESS_KEY_ID: optional,
    PKG_SERVER_S3_SECRET_ACCESS_KEY: optional,
    PKG_SERVER_DATA_DIR: optional,
    PORT: optional,
    PKG_SERVER_TRUSTED_PROXIES: optional,
});

export type Environment = z.infer<typeof environmentSchema>;

export function crossFieldIssues(environment: Environment, runtime: Runtime): ConfigIssue[] {
    const local = isLocalDevelopmentOrigin(canonicalOrigin(environment.PKG_SERVER_ORIGIN) ?? "");
    return [
        ...storageIssues(environment, runtime),
        ...groupIssues(environment, emailVariables[runtime], !local),
        ...groupIssues(
            environment,
            ["PKG_SERVER_APNS_KEY_ID", "PKG_SERVER_APNS_TEAM_ID", "PKG_SERVER_APNS_PRIVATE_KEY"],
            false,
        ),
        ...apnsIssues(environment),
        ...groupIssues(
            environment,
            [
                "PKG_SERVER_APP_STORE_CONNECT_ISSUER_ID",
                "PKG_SERVER_APP_STORE_CONNECT_KEY_ID",
                "PKG_SERVER_APP_STORE_CONNECT_PRIVATE_KEY",
            ],
            false,
        ),
        ...groupIssues(
            environment,
            ["PKG_SERVER_PROFILE_SIGNING_CERTIFICATE", "PKG_SERVER_PROFILE_SIGNING_KEY"],
            false,
        ),
        ...pemIssues(environment),
        ...nodeIssues(environment, runtime),
    ];
}

export type OptionalVariable = {
    [K in keyof Environment]-?: undefined extends Environment[K] ? K : never;
}[keyof Environment];

// Workers sends through Cloudflare Email Service's binding, which needs no credential.
const emailVariables: Record<Runtime, readonly OptionalVariable[]> = {
    workers: ["PKG_SERVER_EMAIL_FROM"],
    node: ["PKG_SERVER_RESEND_API_KEY", "PKG_SERVER_EMAIL_FROM"],
};

/** Variables that only work together: all set, or (unless required) none. */
function groupIssues(
    environment: Environment,
    variables: readonly OptionalVariable[],
    requiredGroup: boolean,
): ConfigIssue[] {
    const missing = variables.filter(variable => environment[variable] === undefined);
    if (missing.length === 0 || (!requiredGroup && missing.length === variables.length)) return [];
    const together = variables.join(", ");
    return missing.map(variable => ({
        variable,
        message: requiredGroup
            ? `Required: set ${together}.`
            : `Set ${together} together, or none of them.`,
    }));
}

function storageIssues(environment: Environment, runtime: Runtime): ConfigIssue[] {
    const allowed: readonly string[] = runtime === "workers" ? ["r2"] : ["filesystem", "s3"];
    const storage = environment.PKG_SERVER_STORAGE;
    if (storage !== undefined && !allowed.includes(storage)) {
        return [
            {
                variable: "PKG_SERVER_STORAGE",
                message: `Use ${allowed.join(" or ")} on ${runtime === "workers" ? "Workers" : "Node"}.`,
            },
        ];
    }
    if (storage !== "s3") return [];
    const s3Issues = groupIssues(
        environment,
        [
            "PKG_SERVER_S3_ENDPOINT",
            "PKG_SERVER_S3_BUCKET",
            "PKG_SERVER_S3_REGION",
            "PKG_SERVER_S3_ACCESS_KEY_ID",
            "PKG_SERVER_S3_SECRET_ACCESS_KEY",
        ],
        true,
    );
    const endpoint = environment.PKG_SERVER_S3_ENDPOINT;
    if (endpoint !== undefined && !/^https?:\/\/[^/]/.test(endpoint)) {
        s3Issues.push({ variable: "PKG_SERVER_S3_ENDPOINT", message: "Use an http(s):// URL." });
    }
    return s3Issues;
}

function apnsIssues(environment: Environment): ConfigIssue[] {
    const issues: ConfigIssue[] = [];
    const team = environment.PKG_SERVER_APNS_TEAM_ID;
    if (team !== undefined && team !== environment.PKG_SERVER_PKG_TEAM_ID) {
        issues.push({
            variable: "PKG_SERVER_APNS_TEAM_ID",
            message:
                "APNs keys reach only their own team's apps: use PKG_SERVER_PKG_TEAM_ID's team.",
        });
    }
    const key = environment.PKG_SERVER_APNS_PRIVATE_KEY;
    if (key !== undefined && !key.includes("-----BEGIN PRIVATE KEY-----")) {
        issues.push({
            variable: "PKG_SERVER_APNS_PRIVATE_KEY",
            message: "Use the contents of the .p8 key file, starting -----BEGIN PRIVATE KEY-----.",
        });
    }
    return issues;
}

const pemMarkers = [
    ["PKG_SERVER_APP_STORE_CONNECT_PRIVATE_KEY", "-----BEGIN PRIVATE KEY-----", ".p8 key file"],
    [
        "PKG_SERVER_PROFILE_SIGNING_CERTIFICATE",
        "-----BEGIN CERTIFICATE-----",
        "PEM certificate chain",
    ],
    ["PKG_SERVER_PROFILE_SIGNING_KEY", "-----BEGIN PRIVATE KEY-----", "PEM (PKCS #8) private key"],
] as const;

function pemIssues(environment: Environment): ConfigIssue[] {
    return pemMarkers.flatMap(([variable, marker, what]) => {
        const value = environment[variable];
        return value === undefined || value.includes(marker)
            ? []
            : [{ variable, message: `Use the contents of the ${what}, starting ${marker}.` }];
    });
}

function nodeIssues(environment: Environment, runtime: Runtime): ConfigIssue[] {
    if (runtime !== "node") return [];
    const issues: ConfigIssue[] = [];
    if (environment.PKG_SERVER_DATA_DIR === undefined) {
        issues.push({
            variable: "PKG_SERVER_DATA_DIR",
            message: "Set the persistent directory for the SQLite database and artifacts.",
        });
    }
    const port = environment.PORT === undefined ? 3000 : Number(environment.PORT);
    if (!Number.isInteger(port) || port < 1 || port > 65535) {
        issues.push({ variable: "PORT", message: "Use a TCP port between 1 and 65535." });
    }
    if (trustedProxies(environment).some(address => !addressPattern.test(address))) {
        issues.push({
            variable: "PKG_SERVER_TRUSTED_PROXIES",
            message: "Use comma-separated IP addresses or CIDR ranges, such as 172.16.0.0/12.",
        });
    }
    return issues;
}

export function trustedProxies(environment: Environment): string[] {
    return (environment.PKG_SERVER_TRUSTED_PROXIES ?? "")
        .split(",")
        .map(address => address.trim())
        .filter(address => address !== "");
}
