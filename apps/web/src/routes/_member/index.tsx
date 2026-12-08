import { useInfiniteQuery } from "@tanstack/react-query";
import { createFileRoute, Link } from "@tanstack/react-router";

import { listAppsInfiniteOptions } from "../../api/generated/@tanstack/react-query.gen";
import { AppSummary } from "../../components/app-card";
import { Button } from "../../components/ui/button";
import { pageTitle } from "../../lib/page-title";
import { cursorPages } from "../../lib/pagination";

export const Route = createFileRoute("/_member/")({
    loader: ({ context }) =>
        context.queryClient.ensureInfiniteQueryData({
            ...listAppsInfiniteOptions({ client: context.api }),
            ...cursorPages({}),
        }),
    head: ({ match }) => ({ meta: [{ title: pageTitle("Apps", match.context.store.name) }] }),
    component: Catalog,
});

function Catalog() {
    const { api } = Route.useRouteContext();
    const apps = useInfiniteQuery({
        ...listAppsInfiniteOptions({ client: api }),
        ...cursorPages({}),
    });
    const items = (apps.data?.pages ?? []).flatMap(page => page.items);
    return (
        <section className="flex flex-col gap-6" aria-labelledby="apps">
            <header className="flex flex-col gap-2">
                <h1 id="apps" className="text-3xl font-semibold">
                    Apps
                </h1>
                <p className="text-ink-muted">
                    Every app published to this store. Installing a build replaces a copy of the
                    same app already on your iPhone and keeps its data.{" "}
                    <Link to="/get-pkg" className="text-accent underline underline-offset-4">
                        Get pkg
                    </Link>{" "}
                    to install and update them from your iPhone.
                </p>
            </header>
            {items.length === 0 ? (
                <p className="text-ink-muted">
                    No apps yet. When the store's operator publishes one, it appears here.
                </p>
            ) : (
                <ul className="divide-y divide-border rounded-lg border border-border bg-surface">
                    {items.map(app => (
                        <li key={app.id}>
                            <Link
                                to="/apps/$appId"
                                params={{ appId: app.id }}
                                className="block px-4 py-3 hover:bg-surface-muted"
                            >
                                <AppSummary app={app} />
                            </Link>
                        </li>
                    ))}
                </ul>
            )}
            {apps.hasNextPage ? (
                <Button
                    variant="secondary"
                    className="self-start"
                    isPending={apps.isFetchingNextPage}
                    onPress={() => void apps.fetchNextPage()}
                >
                    Show more apps
                </Button>
            ) : null}
        </section>
    );
}
