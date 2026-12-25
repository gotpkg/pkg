import { eq } from "drizzle-orm";

import { artifacts, uploads } from "../src/db/catalog";
import { inspectUpload } from "../src/publication/stage";
import { findUpload } from "../src/uploads/records";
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

/**
 * As a staged upload is stored when the server inspected it, for a publication it then refused,
 * before it read presence schemes.
 */
export async function markInspectedBeforeSchemes(
    context: TestContext,
    uploadId: string,
): Promise<void> {
    const inspection = await inspectUpload(context, await findUpload(context, uploadId));
    const { presenceScheme: _scheme, ...legacy } = inspection;
    await context.persistence.db
        .update(uploads)
        .set({ inspection: legacy })
        .where(eq(uploads.id, uploadId));
}
