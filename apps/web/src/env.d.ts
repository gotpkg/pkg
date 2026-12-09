declare namespace App {
    interface Locals {
        /** What the runtime gives the pages for this request. */
        page: import("./runtime/page-context").PageContext;
        /** The API as this request's visitor (src/middleware.ts). */
        api: import("./server/request-api").RequestApi;
        /** The signed-in member, or null on a page a visitor may open without a session. */
        member: import("./api/generated").Me | null;
    }
}
