// Brings the module into every program that checks this augmentation.
import type {} from "@tanstack/react-start";

/** The store's public facts a page may show. */
export interface StoreInfo {
    /** The canonical origin, `STORE_ORIGIN`. */
    readonly origin: string;
    readonly name: string;
    /** pkg's own app: the one /get-pkg offers. */
    readonly pkgTeamId: string;
    readonly pkgBundleId: string;
}

/** What a runtime gives the pages for one request. */
export interface PageContext {
    /** Calls the store API in process for this request: no network hop. */
    fetchApi(request: Request): Promise<Response>;
    readonly store: StoreInfo;
}

declare module "@tanstack/react-start" {
    interface Register {
        server: { requestContext: PageContext };
    }
}
