import { useQueryClient, useSuspenseQuery } from "@tanstack/react-query";
import { createFileRoute, useHydrated } from "@tanstack/react-router";
import { useState } from "react";

import type { AutomationCredentialIssued } from "../../../api/generated";
import { createAutomationCredential, revokeAutomationCredential } from "../../../api/generated";
import {
    listAppsOptions,
    listAutomationCredentialsOptions,
} from "../../../api/generated/@tanstack/react-query.gen";
import { CopyButton } from "../../../components/copy-button";
import { Time } from "../../../components/time";
import { Button } from "../../../components/ui/button";
import { ConfirmButton } from "../../../components/ui/confirm-dialog";
import { Notice } from "../../../components/ui/notice";
import { TextField } from "../../../components/ui/text-field";
import { pageTitle } from "../../../lib/page-title";
import { problemMessage } from "../../../lib/problems";

const LIST = { query: { limit: 100 } } as const;

export const Route = createFileRoute("/_member/admin/automation")({
    loader: ({ context }) =>
        Promise.all([
            context.queryClient.ensureQueryData(
                listAutomationCredentialsOptions({ client: context.api, ...LIST }),
            ),
            context.queryClient.ensureQueryData(listAppsOptions({ client: context.api, ...LIST })),
        ]),
    head: ({ match }) => ({
        meta: [{ title: pageTitle("Publishing credentials", match.context.store.name) }],
    }),
    component: Automation,
});

function Automation() {
    const { api } = Route.useRouteContext();
    const queryClient = useQueryClient();
    const credentials = useSuspenseQuery(
        listAutomationCredentialsOptions({ client: api, ...LIST }),
    );
    const apps = useSuspenseQuery(listAppsOptions({ client: api, ...LIST })).data.items;
    // A box ticked before hydration would not reach `appIds`, like text in a TextField.
    const hydrated = useHydrated();
    const [name, setName] = useState("");
    const [days, setDays] = useState("90");
    const [appIds, setAppIds] = useState<string[]>([]);
    const [issued, setIssued] = useState<AutomationCredentialIssued | null>(null);
    const [error, setError] = useState<string | null>(null);
    const appName = (id: string) => apps.find(app => app.id === id)?.name ?? id;

    return (
        <section className="flex flex-col gap-8" aria-labelledby="automation">
            <header className="flex flex-col gap-2">
                <h1 id="automation" className="text-3xl font-semibold">
                    Publishing credentials
                </h1>
                <p className="text-ink-muted">
                    For <code>pkg store publish</code> in CI or scripts. A credential can only
                    publish, optionally only some apps, and expires.
                </p>
            </header>
            <form
                aria-labelledby="new-credential"
                className="flex flex-col gap-4 rounded-lg border border-border bg-surface p-4"
                onSubmit={async event => {
                    event.preventDefault();
                    setError(null);
                    setIssued(null);
                    const { data, error: failure } = await createAutomationCredential({
                        client: api,
                        body: {
                            name: name.trim(),
                            expiresInDays: Number(days),
                            ...(appIds.length === 0 ? {} : { appIds }),
                        },
                    });
                    if (data === undefined) {
                        setError(problemMessage(failure));
                        return;
                    }
                    setIssued(data);
                    setName("");
                    setAppIds([]);
                    await queryClient.invalidateQueries();
                }}
            >
                <h2 id="new-credential" className="font-semibold">
                    New credential
                </h2>
                <TextField
                    label="Name"
                    value={name}
                    onChange={setName}
                    isRequired
                    description="Where it is used, such as the CI service."
                />
                <TextField
                    label="Expires after (days)"
                    inputMode="numeric"
                    value={days}
                    onChange={setDays}
                    isRequired
                    description="1 to 366 days."
                />
                {apps.length === 0 ? null : (
                    <fieldset className="flex flex-col gap-1.5">
                        <legend className="text-sm font-medium">
                            Only these apps (none checked: every app)
                        </legend>
                        {apps.map(app => (
                            <label key={app.id} className="flex items-center gap-2 text-sm">
                                <input
                                    type="checkbox"
                                    disabled={!hydrated}
                                    checked={appIds.includes(app.id)}
                                    onChange={event =>
                                        setAppIds(
                                            event.target.checked
                                                ? [...appIds, app.id]
                                                : appIds.filter(id => id !== app.id),
                                        )
                                    }
                                />
                                {app.name}
                            </label>
                        ))}
                    </fieldset>
                )}
                {error === null ? null : <Notice tone="danger">{error}</Notice>}
                <Button type="submit" className="self-start">
                    Create credential
                </Button>
            </form>
            {issued === null ? null : (
                <Notice tone="success">
                    <div className="flex flex-col gap-2">
                        <span>
                            Copy this secret now: it is shown only once. Store it as{" "}
                            <code>PKG_STORE_TOKEN</code> where <code>pkg store publish</code> runs.
                        </span>
                        <code className="font-mono text-xs break-all">{issued.secret}</code>
                        <span>
                            <CopyButton text={issued.secret} label="Copy secret" />
                        </span>
                    </div>
                </Notice>
            )}
            <ul className="divide-y divide-border rounded-lg border border-border bg-surface">
                {credentials.data.items.length === 0 ? (
                    <li className="px-4 py-3 text-ink-muted">No publishing credentials.</li>
                ) : null}
                {credentials.data.items.map(credential => (
                    <li key={credential.id} className="flex flex-wrap items-center gap-3 px-4 py-3">
                        <div className="mr-auto flex flex-col">
                            <span className="font-medium">
                                {credential.name}{" "}
                                <code className="text-sm text-ink-muted">{credential.prefix}…</code>
                            </span>
                            <span className="text-sm text-ink-muted">
                                {credential.appIds === null
                                    ? "Every app"
                                    : credential.appIds.map(appName).join(", ")}
                                . Created <Time value={credential.createdAt} dateOnly />, expires{" "}
                                <Time value={credential.expiresAt} dateOnly />
                                {credential.lastUsedAt === null ? (
                                    ", never used"
                                ) : (
                                    <>
                                        , last used <Time value={credential.lastUsedAt} dateOnly />
                                    </>
                                )}
                                .
                            </span>
                        </div>
                        {credential.revokedAt === null ? (
                            <ConfirmButton
                                label="Revoke"
                                title={`Revoke ${credential.name}?`}
                                confirmLabel="Revoke"
                                onConfirm={async () => {
                                    const { error: failure } = await revokeAutomationCredential({
                                        client: api,
                                        path: { credentialId: credential.id },
                                    });
                                    setError(
                                        failure === undefined ? null : problemMessage(failure),
                                    );
                                    await queryClient.invalidateQueries();
                                }}
                            >
                                <p>Publishing with it stops working at once.</p>
                            </ConfirmButton>
                        ) : (
                            <span className="text-sm text-ink-muted">
                                Revoked <Time value={credential.revokedAt} dateOnly />
                            </span>
                        )}
                    </li>
                ))}
            </ul>
        </section>
    );
}
