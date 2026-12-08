import type { PageContext } from "../pages/page-context";
import { renderPage } from "../pages/render";
import { serveStaticFile } from "./serve-static";

/**
 * The Node build's page handler, which apps/server mounts after `/api` and `/dl`: the built static
 * files, then every page.
 */
export async function handlePage(request: Request, context: PageContext): Promise<Response> {
    return (await serveStaticFile(request)) ?? renderPage(request, context);
}
