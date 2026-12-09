import type { PageContext } from "../runtime/page-context";
import { renderPage } from "../runtime/render";
import { serveStaticFile } from "./serve-static";

/**
 * The Node build's page handler, which apps/server mounts after `/api` and `/dl`: the built static
 * files, then every page.
 */
export async function handlePage(request: Request, context: PageContext): Promise<Response> {
    return (
        (await serveStaticFile(request)) ??
        renderPage(request, context, {
            finish(state, response) {
                const headers = new Headers(response.headers);
                for (const cookie of state.cookies.consume()) {
                    headers.append("set-cookie", cookie);
                }
                return new Response(response.body, {
                    status: response.status,
                    statusText: response.statusText,
                    headers,
                });
            },
        })
    );
}
