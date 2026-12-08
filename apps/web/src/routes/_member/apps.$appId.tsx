import {
    useQuery,
    useQueryClient,
    useInfiniteQuery,
    useSuspenseQuery,
} from "@tanstack/react-query";
import { createFileRoute, notFound } from "@tanstack/react-router";
import { useState } from "react";

import type { App, Artifact } from "../../api/generated";
import { createInstallationGrant, setCurrentArtifact, withdrawArtifact } from "../../api/generated";
import {
    getAppOptions,
    listAppInstallationsOptions,
    listReleasesInfiniteOptions,
} from "../../api/generated/@tanstack/react-query.gen";
import type { Client } from "../../api/generated/client";
import { AppArtwork } from "../../components/app-artwork";
import { BuildFacts } from "../../components/build-facts";
import { InstallRequest } from "../../components/install-request";
import { Time } from "../../components/time";
import { Button } from "../../components/ui/button";
import { ConfirmButton } from "../../components/ui/confirm-dialog";
import { Notice } from "../../components/ui/notice";
import { formatVersion } from "../../lib/format";
import { pageTitle } from "../../lib/page-title";
import { cursorPages } from "../../lib/pagination";
import { hasProblemCode, hasStatus, problemMessage } from "../../lib/problems";

export const Route = createFileRoute("/_member/apps/$appId")({
    loader: async ({ context, params }) => {
        const options = { client: context.api, path: { appId: params.appId } };
        try {
            const app = await context.queryClient.ensureQueryData(getAppOptions(options));
            await context.queryClient.ensureInfiniteQueryData({
                ...listReleasesInfiniteOptions(options),
                ...cursorPages({ path: options.path }),
            });
            return { name: app.name };
        } catch (error) {
            if (hasStatus(error, 404)) {
                throw notFound();
            }
            throw error;
        }
    },
    head: ({ match, loaderData }) => ({
        meta: [{ title: pageTitle(loaderData?.name ?? "App", match.context.store.name) }],
    }),
    component: AppPage,
});

function handOff(itmsServicesUrl: string) {
    window.location.assign(itmsServicesUrl);
}

function requestGrant(api: Client, artifactId: string) {
    return async () =>
        (await createInstallationGrant({ client: api, path: { artifactId }, throwOnError: true }))
            .data;
}

function AppPage() {
    const { api, me } = Route.useRouteContext();
    const { appId } = Route.useParams();
    const app = useSuspenseQuery(getAppOptions({ client: api, path: { appId } })).data;
    const administrator = me.role === "administrator";
    return (
        <article className="flex flex-col gap-10">
            <header className="flex items-start gap-4">
                <AppArtwork name={app.name} artworkUrl={app.artworkUrl} className="size-20" />
                <div className="flex flex-col gap-1">
                    <h1 className="text-3xl font-semibold">{app.name}</h1>
                    <p className="font-mono text-sm text-ink-muted">{app.bundleId}</p>
                    {app.description === null ? null : <p>{app.description}</p>}
                </div>
            </header>
            <CurrentBuild app={app} api={api} />
            <YourCopy app={app} />
            <History app={app} api={api} administrator={administrator} />
            {administrator ? <Installations appId={app.id} api={api} /> : null}
        </article>
    );
}

function CurrentBuild({ app, api }: { app: App; api: Client }) {
    const current = app.current;
    return (
        <section className="flex flex-col gap-4" aria-labelledby="current-build">
            <h2 id="current-build" className="text-xl font-semibold">
                Current build
            </h2>
            {current === null ? (
                <p className="text-ink-muted">No build of this app is available to install.</p>
            ) : (
                <>
                    <BuildFacts artifact={current} />
                    <p>
                        Installing this build replaces a copy of the same app already on your iPhone
                        and keeps its data.
                    </p>
                    {current.state === "available" ? (
                        <InstallRequest
                            appName={app.name}
                            requestGrant={requestGrant(api, current.id)}
                            handOff={handOff}
                        />
                    ) : (
                        <Notice>{unavailableReason(current)}</Notice>
                    )}
                    <p className="text-sm text-ink-muted">
                        A build installs only on iPhones its provisioning profile lists. The store
                        cannot tell which iPhone is yours: if iOS refuses the installation, ask the
                        store's operator to register your device and publish a new build.
                    </p>
                </>
            )}
        </section>
    );
}

function unavailableReason(artifact: Artifact): string {
    return artifact.state === "withdrawn"
        ? "This build was withdrawn and cannot be installed."
        : artifact.state === "expired"
          ? "This build's provisioning profile expired, so iOS would refuse it."
          : "This build cannot be installed.";
}

function YourCopy({ app }: { app: App }) {
    const { lastReport, lastRequest, updateAvailable } = app.caller;
    if (lastReport === null && lastRequest === null) {
        return null;
    }
    return (
        <section className="flex flex-col gap-2" aria-labelledby="your-copy">
            <h2 id="your-copy" className="text-xl font-semibold">
                Your copy
            </h2>
            {lastReport === null ? null : (
                <p>
                    Your iPhone last reported running {formatVersion(lastReport)} on{" "}
                    <Time value={lastReport.lastSeenAt} />.
                    {updateAvailable ? " An update is available." : ""}
                </p>
            )}
            {lastRequest === null ? null : (
                <p className="text-ink-muted">
                    You last requested an installation on <Time value={lastRequest.requestedAt} />.
                </p>
            )}
        </section>
    );
}

function History({ app, api, administrator }: { app: App; api: Client; administrator: boolean }) {
    const releases = useInfiniteQuery({
        ...listReleasesInfiniteOptions({ client: api, path: { appId: app.id } }),
        ...cursorPages({ path: { appId: app.id } }),
    });
    const builds = (releases.data?.pages ?? []).flatMap(page => page.items);
    return (
        <section className="flex flex-col gap-4" aria-labelledby="history">
            <h2 id="history" className="text-xl font-semibold">
                Build history
            </h2>
            <p className="text-sm text-ink-muted">
                An older build may not read data a newer build saved. Install one only when you know
                it is safe for this app.
            </p>
            <ul className="flex flex-col gap-3">
                {builds.map(build => (
                    <li key={build.id} className="rounded-lg border border-border bg-surface p-4">
                        <BuildEntry
                            app={app}
                            build={build}
                            api={api}
                            administrator={administrator}
                        />
                    </li>
                ))}
            </ul>
            {releases.hasNextPage ? (
                <Button
                    variant="secondary"
                    className="self-start"
                    isPending={releases.isFetchingNextPage}
                    onPress={() => void releases.fetchNextPage()}
                >
                    Show older builds
                </Button>
            ) : null}
        </section>
    );
}

const STATE_LABELS: Record<string, string> = {
    available: "Available",
    withdrawn: "Withdrawn",
    expired: "Expired",
};

function BuildEntry({
    app,
    build,
    api,
    administrator,
}: {
    app: App;
    build: Artifact;
    api: Client;
    administrator: boolean;
}) {
    const queryClient = useQueryClient();
    const [error, setError] = useState<string | null>(null);
    const label = build.current ? "Current" : (STATE_LABELS[build.state] ?? build.state);

    async function act(action: () => Promise<unknown>) {
        setError(null);
        try {
            await action();
        } catch (failure) {
            setError(
                hasProblemCode(failure, "app.current-changed")
                    ? "Someone changed the current build since this page loaded. The list now shows the latest state; choose again."
                    : problemMessage(failure),
            );
        }
        await queryClient.invalidateQueries();
    }

    return (
        <details className="group flex flex-col gap-3" open={build.current}>
            <summary className="flex cursor-pointer items-center gap-3">
                <span className="font-medium">{formatVersion(build)}</span>
                <span className="rounded-full bg-surface-muted px-2.5 py-0.5 text-xs">{label}</span>
                <span className="ml-auto text-sm text-ink-muted">
                    <Time value={build.publishedAt} />
                </span>
            </summary>
            <div className="mt-3 flex flex-col gap-4">
                <BuildFacts artifact={build} />
                {build.state === "available" && !build.current ? (
                    <InstallRequest
                        appName={app.name}
                        requestGrant={requestGrant(api, build.id)}
                        handOff={handOff}
                    />
                ) : null}
                {administrator ? (
                    <div className="flex flex-wrap gap-2 border-t border-border pt-3">
                        {build.state === "available" && !build.current ? (
                            <Button
                                variant="secondary"
                                size="sm"
                                onPress={() =>
                                    void act(() =>
                                        setCurrentArtifact({
                                            client: api,
                                            path: { appId: app.id },
                                            body: {
                                                artifactId: build.id,
                                                expectedCurrentArtifactId: app.current?.id ?? null,
                                            },
                                            throwOnError: true,
                                        }),
                                    )
                                }
                            >
                                Make current
                            </Button>
                        ) : null}
                        {build.state === "withdrawn" ? null : (
                            <ConfirmButton
                                label="Withdraw"
                                title={`Withdraw ${app.name} ${formatVersion(build)}?`}
                                confirmLabel="Withdraw build"
                                onConfirm={() =>
                                    void act(() =>
                                        withdrawArtifact({
                                            client: api,
                                            path: { artifactId: build.id },
                                            throwOnError: true,
                                        }),
                                    )
                                }
                            >
                                <p>
                                    Members can no longer install this build, and links already
                                    handed out stop working. Copies already installed keep working.
                                </p>
                            </ConfirmButton>
                        )}
                    </div>
                ) : null}
                {error === null ? null : <Notice tone="danger">{error}</Notice>}
            </div>
        </details>
    );
}

function Installations({ appId, api }: { appId: string; api: Client }) {
    const installations = useQuery(listAppInstallationsOptions({ client: api, path: { appId } }));
    const items = installations.data?.items ?? [];
    return (
        <section className="flex flex-col gap-3" aria-labelledby="installations">
            <h2 id="installations" className="text-xl font-semibold">
                Members' latest reported builds
            </h2>
            <p className="text-sm text-ink-muted">
                Only apps that include pkg's update library report the build they run.
            </p>
            {items.length === 0 ? (
                <p className="text-ink-muted">No launch reports.</p>
            ) : (
                <table className="w-full text-left text-sm">
                    <thead>
                        <tr className="border-b border-border">
                            <th className="py-2 font-medium">Member</th>
                            <th className="py-2 font-medium">Build</th>
                            <th className="py-2 font-medium">iOS</th>
                            <th className="py-2 font-medium">Last seen</th>
                        </tr>
                    </thead>
                    <tbody>
                        {items.map(item => (
                            <tr key={item.installationId} className="border-b border-border">
                                <td className="py-2">
                                    {item.member.name}{" "}
                                    <span className="text-ink-muted">{item.member.email}</span>
                                </td>
                                <td className="py-2">{formatVersion(item)}</td>
                                <td className="py-2">{item.osVersion}</td>
                                <td className="py-2">
                                    <Time value={item.lastSeenAt} />
                                </td>
                            </tr>
                        ))}
                    </tbody>
                </table>
            )}
        </section>
    );
}
