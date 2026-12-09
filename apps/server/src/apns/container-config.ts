import { z } from "zod";

import type { ApnsCredentials } from "./types";

export interface ContainerConfig {
    credentials: ApnsCredentials;
    topic: string;
    secret: string;
    port: number;
}

const present = (message: string) => z.string({ error: message }).trim().min(1, { error: message });

// Only what sending needs: the Container never receives the server's auth secret or database.
const containerEnvironment = z.object({
    PKG_SERVER_APNS_KEY_ID: present("Set the APNs key ID."),
    PKG_SERVER_APNS_TEAM_ID: present("Set the APNs key's team ID."),
    PKG_SERVER_APNS_PRIVATE_KEY: present("Set the .p8 key's contents.").refine(
        value => value.includes("-----BEGIN PRIVATE KEY-----"),
        { error: "Use the contents of the .p8 key file, starting -----BEGIN PRIVATE KEY-----." },
    ),
    PKG_SERVER_PKG_BUNDLE_ID: present(
        "Set the pkg app's bundle ID, the only topic this sender serves.",
    ),
    PKG_SERVER_APNS_SENDER_SECRET: present("Set the secret the Worker presents.").refine(
        value => value.length >= 32,
        { error: "Use a secret of at least 32 characters." },
    ),
    PORT: z.coerce
        .number()
        .int()
        .min(1, { error: "Use a TCP port between 1 and 65535." })
        .max(65535, { error: "Use a TCP port between 1 and 65535." })
        .default(8080),
});

/** Validates the APNs Container's environment, naming every problem and never a value. */
export function parseContainerConfig(
    variables: Readonly<Record<string, string | undefined>>,
): ContainerConfig {
    const parsed = containerEnvironment.safeParse(variables);
    if (!parsed.success) {
        const problems = parsed.error.issues.map(
            issue => `- ${String(issue.path[0])}: ${issue.message}`,
        );
        throw new Error(`The APNs sender's configuration is not valid:\n${problems.join("\n")}`);
    }
    const environment = parsed.data;
    return {
        credentials: {
            keyId: environment.PKG_SERVER_APNS_KEY_ID,
            teamId: environment.PKG_SERVER_APNS_TEAM_ID,
            // Single-line environments carry the PEM's newlines as `\n`.
            privateKey: environment.PKG_SERVER_APNS_PRIVATE_KEY.replaceAll("\\n", "\n"),
        },
        topic: environment.PKG_SERVER_PKG_BUNDLE_ID,
        secret: environment.PKG_SERVER_APNS_SENDER_SECRET,
        port: environment.PORT,
    };
}
