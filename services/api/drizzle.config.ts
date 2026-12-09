import { defineConfig } from "drizzle-kit";

// `mise run server:db:generate <name>` diffs server-core's Drizzle schema (the server's tables and
// Better Auth's generated ones) against drizzle/'s latest snapshot and writes the next migration
// to drizzle/<timestamp>_<name>/migration.sql. The same SQL migrates D1 (Wrangler applies it) and
// the Node server's SQLite; drizzle-kit never connects to a database.
export default defineConfig({
    dialect: "sqlite",
    schema: "../../packages/server-core/src/db/index.ts",
    out: "./drizzle",
});
