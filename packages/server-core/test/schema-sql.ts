import { generateDrizzleJson, generateMigration } from "drizzle-kit/payload/sqlite";

import * as schema from "../src/db/index";

/** The schema's DDL, as drizzle-kit generates the first migration from it. */
export async function schemaStatements(): Promise<string[]> {
    const empty = await generateDrizzleJson({});
    const current = await generateDrizzleJson(schema);
    return generateMigration(empty, current);
}
