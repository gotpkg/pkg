import type { QueryClient } from "@tanstack/react-query";
import { createRootRouteWithContext, HeadContent, Outlet, Scripts } from "@tanstack/react-router";
import { lazy, type ReactNode, Suspense } from "react";

import type { Client } from "../api/generated/client";
import { storeInfoOptions } from "../lib/store-info";

import appCss from "../styles/app.css?url";

export type RouterContext = { queryClient: QueryClient; api: Client };

// Development only: Vite drops this branch, and the devtools with it, from production builds.
const Devtools = import.meta.env.DEV ? lazy(() => import("../components/devtools")) : () => null;

export const Route = createRootRouteWithContext<RouterContext>()({
    beforeLoad: async ({ context }) => ({
        store: await context.queryClient.ensureQueryData(storeInfoOptions),
    }),
    head: ({ match }) => ({
        meta: [
            { charSet: "utf-8" },
            { name: "viewport", content: "width=device-width, initial-scale=1" },
            // Pages show installation links; none may leave in a Referer.
            { name: "referrer", content: "no-referrer" },
            { title: match.context.store.name },
        ],
        links: [
            { rel: "stylesheet", href: appCss },
            { rel: "icon", href: "/favicon.svg", type: "image/svg+xml" },
        ],
    }),
    shellComponent: RootDocument,
    component: Outlet,
});

function RootDocument({ children }: { children: ReactNode }) {
    return (
        <html lang="en">
            <head>
                <HeadContent />
            </head>
            <body className="min-h-dvh bg-canvas text-ink antialiased">
                {children}
                <Suspense>
                    <Devtools />
                </Suspense>
                <Scripts />
            </body>
        </html>
    );
}
