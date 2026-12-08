import pages from "@tanstack/react-start/server-entry";

import { withPageHeaders } from "./headers";
import type { PageContext } from "./page-context";

/** Renders a page (or answers a server function) with TanStack Start for one request. */
export async function renderPage(request: Request, context: PageContext): Promise<Response> {
    return withPageHeaders(await pages.fetch(request, { context }));
}
