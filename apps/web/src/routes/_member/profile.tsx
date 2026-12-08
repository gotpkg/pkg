import { useQuery, useQueryClient, useSuspenseQuery } from "@tanstack/react-query";
import { createFileRoute, useRouter } from "@tanstack/react-router";
import { useState } from "react";

import {
    deleteMyImage,
    postAuthPasskeyDeletePasskey,
    postAuthTwoFactorDisable,
    putMyImage,
    updateMe,
} from "../../api/generated";
import {
    getAuthPasskeyListUserPasskeysOptions,
    getMeOptions,
    getSessionOptions,
    listUserAccountsOptions,
} from "../../api/generated/@tanstack/react-query.gen";
import type { Client } from "../../api/generated/client";
import { Avatar } from "../../components/avatar";
import { CredentialError } from "../../components/credential-error";
import { PasswordForm } from "../../components/password-form";
import { PhotoPicker } from "../../components/photo-picker";
import { Time } from "../../components/time";
import { TotpSetup } from "../../components/totp-setup";
import { Button } from "../../components/ui/button";
import { ConfirmButton } from "../../components/ui/confirm-dialog";
import { Notice } from "../../components/ui/notice";
import { TextField } from "../../components/ui/text-field";
import { authClient } from "../../lib/auth-client";
import { pageTitle } from "../../lib/page-title";
import { problemMessage } from "../../lib/problems";

export const Route = createFileRoute("/_member/profile")({
    head: ({ match }) => ({ meta: [{ title: pageTitle("Profile", match.context.store.name) }] }),
    component: Profile,
});

function Profile() {
    const { api } = Route.useRouteContext();
    return (
        <div className="flex flex-col gap-10">
            <h1 className="text-3xl font-semibold">Profile</h1>
            <Identity api={api} />
            <section className="flex flex-col gap-8" aria-labelledby="sign-in-methods">
                <header className="flex flex-col gap-1">
                    <h2 id="sign-in-methods" className="text-xl font-semibold">
                        How you sign in
                    </h2>
                    <p className="text-sm text-ink-muted">
                        You can always sign in with a link sent to your email address. Changes here
                        need a sign-in from the last 10 minutes.
                    </p>
                </header>
                <Passkeys api={api} />
                <PasswordAndAuthenticator api={api} />
            </section>
        </div>
    );
}

function Identity({ api }: { api: Client }) {
    const queryClient = useQueryClient();
    // The header shows the name and photo from the signed-in layout's context.
    const router = useRouter();
    const me = useSuspenseQuery(getMeOptions({ client: api })).data;
    const [name, setName] = useState(me.name);
    const [message, setMessage] = useState<{ tone: "success" | "danger"; text: string } | null>(
        null,
    );

    async function run(action: () => Promise<{ error?: unknown }>, success: string) {
        setMessage(null);
        const { error } = await action();
        setMessage(
            error === undefined
                ? { tone: "success", text: success }
                : { tone: "danger", text: problemMessage(error) },
        );
        await queryClient.invalidateQueries();
        await router.invalidate();
    }

    return (
        <section className="flex flex-col gap-5" aria-labelledby="identity">
            <h2 id="identity" className="sr-only">
                Name and photo
            </h2>
            <div className="flex items-center gap-4">
                <Avatar
                    name={me.name}
                    initials={me.initials}
                    imageUrl={me.imageUrl}
                    className="size-16 text-lg"
                />
                <div className="flex flex-col">
                    <span className="font-semibold">{me.name}</span>
                    <span className="text-sm text-ink-muted">{me.email}</span>
                </div>
            </div>
            <div className="flex flex-wrap items-start gap-3">
                <PhotoPicker
                    label={me.imageUrl === null ? "Add a photo" : "Choose a new photo"}
                    onPick={photo =>
                        void run(
                            () =>
                                putMyImage({
                                    client: api,
                                    body: photo,
                                    headers: { "Content-Type": photo.type },
                                }),
                            "Your photo was saved.",
                        )
                    }
                />
                {me.imageUrl === null ? null : (
                    <Button
                        variant="ghost"
                        size="sm"
                        onPress={() =>
                            void run(
                                () => deleteMyImage({ client: api }),
                                "Your photo was removed.",
                            )
                        }
                    >
                        Remove photo
                    </Button>
                )}
            </div>
            <form
                className="flex max-w-sm flex-col gap-3"
                onSubmit={event => {
                    event.preventDefault();
                    void run(
                        () => updateMe({ client: api, body: { name: name.trim() } }),
                        "Your name was saved.",
                    );
                }}
            >
                <TextField
                    label="Name"
                    autoComplete="name"
                    value={name}
                    onChange={setName}
                    isRequired
                />
                <Button type="submit" variant="secondary" className="self-start">
                    Save name
                </Button>
            </form>
            {message === null ? null : <Notice tone={message.tone}>{message.text}</Notice>}
        </section>
    );
}

function Passkeys({ api }: { api: Client }) {
    const queryClient = useQueryClient();
    const passkeys = useQuery(getAuthPasskeyListUserPasskeysOptions({ client: api }));
    const [error, setError] = useState<unknown>(null);
    const list = passkeys.data ?? [];
    const refresh = () => queryClient.invalidateQueries();
    return (
        <section className="flex flex-col gap-3" aria-labelledby="passkeys">
            <h3 id="passkeys" className="font-semibold">
                Passkeys
            </h3>
            {list.length === 0 ? (
                <p className="text-sm text-ink-muted">No passkeys.</p>
            ) : (
                <ul className="divide-y divide-border rounded-lg border border-border bg-surface">
                    {list.map(passkey => (
                        <li key={passkey.id} className="flex items-center gap-3 px-4 py-3">
                            <span className="mr-auto text-sm">
                                {passkey.name || "Passkey"}
                                {passkey.createdAt === undefined ? null : (
                                    <span className="ml-2 text-ink-muted">
                                        added <Time value={passkey.createdAt} dateOnly />
                                    </span>
                                )}
                            </span>
                            <ConfirmButton
                                label="Remove"
                                title="Remove this passkey?"
                                confirmLabel="Remove passkey"
                                onConfirm={async () => {
                                    setError(null);
                                    const { error: failure } = await postAuthPasskeyDeletePasskey({
                                        client: api,
                                        body: { id: passkey.id },
                                    });
                                    setError(failure ?? null);
                                    await refresh();
                                }}
                            >
                                <p>
                                    The device or password manager holding it can no longer sign you
                                    in.
                                </p>
                            </ConfirmButton>
                        </li>
                    ))}
                </ul>
            )}
            <CredentialError error={error} />
            <Button
                variant="secondary"
                className="self-start"
                onPress={async () => {
                    setError(null);
                    const result = await authClient.passkey.addPasskey();
                    if (result?.error) {
                        setError(result.error);
                        return;
                    }
                    await refresh();
                }}
            >
                Add a passkey
            </Button>
        </section>
    );
}

function PasswordAndAuthenticator({ api }: { api: Client }) {
    const queryClient = useQueryClient();
    const session = useQuery(getSessionOptions({ client: api }));
    const accounts = useQuery(listUserAccountsOptions({ client: api }));
    const [error, setError] = useState<unknown>(null);
    const [saved, setSaved] = useState<string | null>(null);
    const [password, setPassword] = useState("");
    if (session.data === undefined || accounts.data === undefined) {
        return <div aria-busy="true" />;
    }
    const totp = session.data?.user.twoFactorEnabled === true;
    const hasPassword = accounts.data.some(account => account.providerId === "credential");
    const refresh = () => queryClient.invalidateQueries();
    return (
        <>
            <section className="flex flex-col gap-3" aria-labelledby="authenticator">
                <h3 id="authenticator" className="font-semibold">
                    Authenticator app
                </h3>
                {totp ? (
                    <div className="flex flex-col gap-3">
                        <p className="text-sm">
                            Set up. Password sign-in asks for its code every time.
                        </p>
                        <ConfirmButton
                            label="Remove authenticator app"
                            title="Remove your authenticator app?"
                            confirmLabel="Remove authenticator app"
                            onConfirm={async () => {
                                setError(null);
                                const { error: failure } = await postAuthTwoFactorDisable({
                                    client: api,
                                    body: hasPassword ? { password } : {},
                                });
                                setPassword("");
                                setError(failure ?? null);
                                await refresh();
                            }}
                        >
                            <p>
                                Password sign-in stops working until you set up an authenticator app
                                again. Passkeys and sign-in links keep working.
                            </p>
                            {hasPassword ? (
                                <TextField
                                    label="Your password"
                                    type="password"
                                    autoComplete="current-password"
                                    value={password}
                                    onChange={setPassword}
                                    isRequired
                                />
                            ) : null}
                        </ConfirmButton>
                    </div>
                ) : (
                    <>
                        <p className="text-sm text-ink-muted">
                            Needed before you can sign in with a password.
                        </p>
                        <TotpSetup
                            api={api}
                            hasPassword={hasPassword}
                            onConfirmed={() => {
                                setSaved("Your authenticator app is set up.");
                                void refresh();
                            }}
                        />
                    </>
                )}
                <CredentialError error={error} />
            </section>
            <section className="flex flex-col gap-3" aria-labelledby="password">
                <h3 id="password" className="font-semibold">
                    Password
                </h3>
                {totp ? (
                    <PasswordForm
                        api={api}
                        hasPassword={hasPassword}
                        onSaved={() => {
                            setSaved(
                                "Your password was saved. Your other sessions were signed out.",
                            );
                            void refresh();
                        }}
                    />
                ) : (
                    <p className="text-sm text-ink-muted">
                        {hasPassword
                            ? "Password sign-in is off until you set up an authenticator app."
                            : "Set up an authenticator app first."}
                    </p>
                )}
            </section>
            {saved === null ? null : <Notice tone="success">{saved}</Notice>}
        </>
    );
}
