import { createFileRoute } from "@tanstack/react-router";

import { createInstallationGrant } from "../../api/generated";
import { CopyButton } from "../../components/copy-button";
import { InstallRequest } from "../../components/install-request";
import { Notice } from "../../components/ui/notice";
import { connectionLink } from "../../lib/connection-link";
import { findApp } from "../../lib/find-app";
import { formatVersion } from "../../lib/format";
import { pageTitle } from "../../lib/page-title";

export const Route = createFileRoute("/_member/get-pkg")({
    loader: async ({ context }) => ({
        pkg: await findApp(context.api, {
            teamId: context.store.pkgTeamId,
            bundleId: context.store.pkgBundleId,
        }),
    }),
    head: ({ match }) => ({ meta: [{ title: pageTitle("Get pkg", match.context.store.name) }] }),
    component: GetPkg,
});

function GetPkg() {
    const { api, store } = Route.useRouteContext();
    const { pkg } = Route.useLoaderData();
    const current = pkg?.current?.state === "available" ? pkg.current : null;
    return (
        <article className="flex max-w-2xl flex-col gap-8">
            <header className="flex flex-col gap-3">
                <h1 className="text-3xl font-semibold">Get pkg</h1>
                <p>
                    pkg is this store's iPhone app: it lists the store's apps, installs them, and
                    tells you about new builds.
                </p>
                <Notice>
                    pkg needs iOS 27.0 or later. iOS refuses to install it on an older version.
                </Notice>
            </header>
            <section className="flex flex-col gap-3" aria-labelledby="install-pkg">
                <h2 id="install-pkg" className="text-xl font-semibold">
                    1. Install pkg
                </h2>
                {pkg === null || current === null ? (
                    <p className="text-ink-muted">
                        The store's operator has not published an installable build of pkg yet.
                    </p>
                ) : (
                    <>
                        <p>
                            pkg {formatVersion(current)}. Open this page in Safari on your iPhone,
                            then request the installation.
                        </p>
                        <InstallRequest
                            appName="pkg"
                            requestGrant={async () =>
                                (
                                    await createInstallationGrant({
                                        client: api,
                                        path: { artifactId: current.id },
                                        throwOnError: true,
                                    })
                                ).data
                            }
                            handOff={url => window.location.assign(url)}
                        />
                    </>
                )}
            </section>
            <section className="flex flex-col gap-3" aria-labelledby="connect-pkg">
                <h2 id="connect-pkg" className="text-xl font-semibold">
                    2. Connect pkg to this store
                </h2>
                <p>
                    Once pkg is on your iPhone, open this link there. If pkg is already installed,
                    this link is all you need: it sets pkg up for this store without installing
                    anything. It carries no password or sign-in.
                </p>
                <a
                    href={connectionLink(store.origin)}
                    className="self-start text-accent underline underline-offset-4"
                >
                    Connect pkg to {store.name}
                </a>
                <p className="flex flex-wrap items-center gap-2 text-sm text-ink-muted">
                    If the link does not open pkg, enter this address in pkg:
                    <code className="font-mono text-ink">{store.origin}</code>
                    <CopyButton text={store.origin} label="Copy address" />
                </p>
            </section>
        </article>
    );
}
