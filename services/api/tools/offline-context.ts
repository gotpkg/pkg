// A store context for tools that build Better Auth without serving anyone: `store:auth:schema`
// reads its plugins and `store:generate` its OpenAPI document. Neither queries anything, so every
// adapter that could reach a database, storage or a mailbox fails loudly instead.
import type { StoreContext } from "@gotpkg/store-core";

import { parseStoreConfig } from "@gotpkg/store-core";
import { drizzle } from "drizzle-orm/d1";

import { authRevocation } from "../src/auth/revocation";

function unused(name: string): never {
    throw new Error(`An offline tool used ${name}`);
}

function refusing<T extends object>(name: string): T {
    return new Proxy({} as T, { get: (_, key) => unused(`${name}.${String(key)}`) });
}

export function offlineStoreContext(): StoreContext {
    const persistence = {
        db: drizzle(refusing<D1Database>("database")),
        atomic: () => unused("persistence.atomic"),
    };
    return {
        config: parseStoreConfig(
            {
                STORE_ORIGIN: "https://store.example",
                STORE_NAME: "pkg store",
                STORE_PKG_TEAM_ID: "ABCDE12345",
                STORE_AUTH_SECRET: "offline-tool-only-not-a-secret-0123456789",
                STORE_ADMIN_EMAIL: "admin@store.example",
                STORE_RESEND_API_KEY: "unused",
                STORE_EMAIL_FROM: "store@store.example",
            },
            "workers",
        ),
        persistence,
        storage: refusing("storage"),
        clock: { now: () => new Date() },
        sha256: refusing("sha256"),
        random: { bytes: length => crypto.getRandomValues(new Uint8Array(length)) },
        email: { send: () => unused("email") },
        notifications: null,
        authRevocation: authRevocation(persistence),
    };
}
