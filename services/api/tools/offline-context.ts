// A server context for tools that build Better Auth without serving anyone: `server:auth:schema`
// reads its plugins and `server:generate` its OpenAPI document. Neither queries anything, so every
// adapter that could reach a database, storage or a mailbox fails loudly instead.
import type { ServerContext } from "@gotpkg/server-core";

import { parseServerConfig } from "@gotpkg/server-core";
import { drizzle } from "drizzle-orm/d1";

import { authRevocation } from "../src/auth/revocation";

function unused(name: string): never {
    throw new Error(`An offline tool used ${name}`);
}

function refusing<T extends object>(name: string): T {
    return new Proxy({} as T, { get: (_, key) => unused(`${name}.${String(key)}`) });
}

export function offlineServerContext(): ServerContext {
    const persistence = {
        db: drizzle(refusing<D1Database>("database")),
        atomic: () => unused("persistence.atomic"),
    };
    return {
        config: parseServerConfig(
            {
                PKG_SERVER_ORIGIN: "https://server.example",
                PKG_SERVER_PKG_TEAM_ID: "ABCDE12345",
                PKG_SERVER_AUTH_SECRET: "offline-tool-only-not-a-secret-0123456789",
                PKG_SERVER_ADMIN_EMAIL: "admin@server.example",
                PKG_SERVER_EMAIL_FROM: "pkg@server.example",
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
        apple: null,
        webhooks: refusing("webhooks"),
    };
}
