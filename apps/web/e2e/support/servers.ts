import { generateKeyPairSync } from "node:crypto";
import { mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

/** The two runtimes the suite runs the built app on, each with its own server and mailbox. */
export type Harness = "workerd" | "node";

const here = dirname(fileURLToPath(import.meta.url));

/** The bootstrap administrator of every server under test. */
export const ADMIN_EMAIL = "admin@example.test";

/** Configuration shared by both servers; each adds its own origin. */
export const SERVER_SETTINGS = {
    PKG_SERVER_PKG_TEAM_ID: "E2ETEAM001",
    PKG_SERVER_PKG_BUNDLE_ID: "dev.gotpkg.pkg.e2e",
    PKG_SERVER_AUTH_SECRET: "an end-to-end auth secret of at least 32 characters",
    PKG_SERVER_ADMIN_EMAIL: ADMIN_EMAIL,
    // The servers accept push subscriptions only with an APNs key. This one is made for the run
    // and never used: the suite's scripted delivery stands in for APNs.
    PKG_SERVER_APNS_KEY_ID: "E2EKEY0001",
    PKG_SERVER_APNS_TEAM_ID: "E2ETEAM001",
    PKG_SERVER_APNS_PRIVATE_KEY: generateKeyPairSync("ec", { namedCurve: "prime256v1" })
        .privateKey.export({ type: "pkcs8", format: "pem" })
        .toString(),
} as const;

export function mailboxUrl(harness: Harness): string {
    return `http://127.0.0.1:${process.env.E2E_MAIL_SINK_PORT}/${harness}`;
}

/** Where the bootstrap step saves the administrator's signed-in browser state. */
export function adminStatePath(harness: Harness): string {
    const path = join(here, "..", "..", "test-results", ".state", `${harness}-admin.json`);
    mkdirSync(dirname(path), { recursive: true });
    return path;
}
