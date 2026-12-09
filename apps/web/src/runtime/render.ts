import { astro, FetchState } from "astro/fetch";

import { withPageHeaders } from "./headers";
import type { PageContext } from "./page-context";

/** Steps a runtime adds around Astro: serving its static files, and finishing the response. */
export interface RenderHooks {
    /** A response that answers the request before Astro does, such as a static file. */
    before?(state: FetchState): Promise<Response | undefined>;
    /** The response with the cookies the page set. */
    finish(state: FetchState, response: Response): Response;
}

/** Renders a page with Astro for one request, giving it the runtime's context as `locals.page`. */
export async function renderPage(
    request: Request,
    context: PageContext,
    hooks: RenderHooks,
): Promise<Response> {
    const state = new FetchState(request);
    const early = await hooks.before?.(state);
    if (early !== undefined) {
        return early;
    }
    state.locals.page = context;
    return withPageHeaders(hooks.finish(state, await astro(state)));
}
