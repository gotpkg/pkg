import { useMutation, useQueryClient, useSuspenseQuery } from "@tanstack/react-query";
import { createFileRoute, Link } from "@tanstack/react-router";

import {
    deleteMyInstallationMutation,
    listMyInstallationsOptions,
} from "../../api/generated/@tanstack/react-query.gen";
import { Time } from "../../components/time";
import { Button } from "../../components/ui/button";
import { Notice } from "../../components/ui/notice";
import { formatVersion } from "../../lib/format";
import { pageTitle } from "../../lib/page-title";
import { problemMessage } from "../../lib/problems";

export const Route = createFileRoute("/_member/installations")({
    loader: ({ context }) =>
        context.queryClient.ensureQueryData(
            listMyInstallationsOptions({ client: context.api, query: { limit: 100 } }),
        ),
    head: ({ match }) => ({
        meta: [{ title: pageTitle("Installations", match.context.store.name) }],
    }),
    component: Installations,
});

function Installations() {
    const { api } = Route.useRouteContext();
    const queryClient = useQueryClient();
    const list = useSuspenseQuery(
        listMyInstallationsOptions({ client: api, query: { limit: 100 } }),
    );
    const remove = useMutation({
        ...deleteMyInstallationMutation({ client: api }),
        onSettled: () => queryClient.invalidateQueries(),
    });
    return (
        <section className="flex flex-col gap-6" aria-labelledby="installations">
            <header className="flex flex-col gap-2">
                <h1 id="installations" className="text-3xl font-semibold">
                    Installations
                </h1>
                <p className="text-ink-muted">
                    Apps that include pkg's update library report the build they run when they open.
                    A report shows only that the build ran on one of your devices; apps without the
                    library never appear here.
                </p>
            </header>
            {remove.error === null ? null : (
                <Notice tone="danger">{problemMessage(remove.error)}</Notice>
            )}
            {list.data.items.length === 0 ? (
                <p className="text-ink-muted">No launch reports yet.</p>
            ) : (
                <ul className="divide-y divide-border rounded-lg border border-border bg-surface">
                    {list.data.items.map(item => (
                        <li key={item.id} className="flex flex-wrap items-center gap-3 px-4 py-3">
                            <div className="mr-auto flex flex-col">
                                {item.appId === null ? (
                                    <span className="font-medium">
                                        {item.appName ?? item.bundleId}
                                    </span>
                                ) : (
                                    <Link
                                        to="/apps/$appId"
                                        params={{ appId: item.appId }}
                                        className="font-medium underline-offset-4 hover:underline"
                                    >
                                        {item.appName ?? item.bundleId}
                                    </Link>
                                )}
                                <span className="text-sm text-ink-muted">
                                    {formatVersion(item)} on iOS {item.osVersion}. First seen{" "}
                                    <Time value={item.firstSeenAt} />, last seen{" "}
                                    <Time value={item.lastSeenAt} />.
                                </span>
                            </div>
                            {item.updateAvailable ? (
                                <span className="rounded-full bg-accent/15 px-2.5 py-0.5 text-xs font-medium text-accent">
                                    Update available
                                </span>
                            ) : null}
                            <Button
                                variant="ghost"
                                size="sm"
                                onPress={() => remove.mutate({ path: { installationId: item.id } })}
                            >
                                Delete
                            </Button>
                        </li>
                    ))}
                </ul>
            )}
        </section>
    );
}
