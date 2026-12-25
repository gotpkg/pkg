import { eq } from "drizzle-orm";

import { artifacts } from "../src/db/catalog";
import type { TestContext } from "./context";

/** `pkg-` and the SHA-256 of `com.example.boxie`, worked out apart from the server. */
export const boxieScheme = "pkg-fe200b850034a808c981e0c0c9b2293efc64053cf4e66c20cfc0dacfe241f94f";

/** As an artifact published before the server inspected presence schemes is stored. */
export async function markUninspected(context: TestContext, artifactId: string): Promise<void> {
    await context.persistence.db
        .update(artifacts)
        .set({ presenceScheme: null, presenceSchemeInspectedAt: null } as never)
        .where(eq(artifacts.id, artifactId));
}
