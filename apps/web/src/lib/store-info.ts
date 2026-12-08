import { queryOptions } from "@tanstack/react-query";
import { createServerFn, getGlobalStartContext } from "@tanstack/react-start";

import type { StoreInfo } from "../pages/page-context";

/** The store's public facts, from the runtime's configuration rather than the request. */
export const getStoreInfo = createServerFn().handler((): StoreInfo => {
    const context = getGlobalStartContext();
    if (context === undefined) {
        throw new Error("A server function ran without its runtime's page context");
    }
    return context.store;
});

export const storeInfoOptions = queryOptions({
    queryKey: ["store-info"],
    queryFn: () => getStoreInfo(),
    staleTime: Number.POSITIVE_INFINITY,
});
