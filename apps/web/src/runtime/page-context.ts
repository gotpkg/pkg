/** The server's public facts a page may show. */
export interface ServerInfo {
    /** The canonical origin, `PKG_SERVER_ORIGIN`. */
    readonly origin: string;
    /** pkg's own app: the one the home page offers. */
    readonly pkgTeamId: string;
    readonly pkgBundleId: string;
}

/** What a runtime gives the pages for one request, as `Astro.locals.page`. */
export interface PageContext {
    /** Calls the API in process for this request: no network hop. */
    fetchApi(request: Request): Promise<Response>;
    readonly server: ServerInfo;
}
