// Runs before each test file, in workerd. Each test file has its own local D1 database; this
// applies the migrations Wrangler applies in production (vitest.config.ts reads them from
// drizzle/ into the test-only TEST_MIGRATIONS binding).
import { applyD1Migrations, type D1Migration } from "cloudflare:test";
import { env } from "cloudflare:workers";

const { D1, TEST_MIGRATIONS } = env as typeof env & { TEST_MIGRATIONS: D1Migration[] };
await applyD1Migrations(D1, TEST_MIGRATIONS);
