import { mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

/** The two runtimes the suite runs the built app on, each with its own store and mailbox. */
export type Harness = "workerd" | "node";

const here = dirname(fileURLToPath(import.meta.url));

/** The bootstrap administrator of every store under test. */
export const ADMIN_EMAIL = "admin@example.test";

/** Configuration shared by both stores; each adds its own origin. */
export const STORE_SETTINGS = {
    STORE_NAME: "End-to-end Store",
    STORE_PKG_TEAM_ID: "E2ETEAM001",
    STORE_PKG_BUNDLE_ID: "dev.gotpkg.store.e2e",
    STORE_AUTH_SECRET: "an end-to-end auth secret of at least 32 characters",
    STORE_ADMIN_EMAIL: ADMIN_EMAIL,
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
