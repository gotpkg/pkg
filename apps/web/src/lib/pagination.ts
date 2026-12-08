/**
 * Paging for the generated infinite query options: the first page has no cursor (`first` holds
 * the operation's path parameters, if any), and each page names the next one
 * (`{ items, nextCursor }`).
 */
export function cursorPages<First extends object>(first: First) {
    return {
        initialPageParam: { ...first, query: {} },
        getNextPageParam: (page: { nextCursor: string | null }) => page.nextCursor,
    };
}
