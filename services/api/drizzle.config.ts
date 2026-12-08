import { defineConfig } from "drizzle-kit";

// `mise run store:db:generate <name>` diffs store-core's Drizzle schema (the store's tables and
// Better Auth's generated ones) against drizzle/'s latest snapshot and writes the next migration
// to drizzle/<timestamp>_<name>/migration.sql. The same SQL migrates D1 (Wrangler applies it) and
// the Node server's SQLite; drizzle-kit never connects to a database.
export default defineConfig({
    dialect: "sqlite",
    schema: "../../packages/store-core/src/db/index.ts",
    out: "./drizzle",
});
