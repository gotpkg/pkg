import { useQuery, useQueryClient } from "@tanstack/react-query";
import { createFileRoute, Link, useHydrated, useNavigate } from "@tanstack/react-router";
import { useState } from "react";

import type { InspectInvitationResponse } from "../api/generated";
import { acceptInvitation, inspectInvitation, putMyImage, renewInvitation } from "../api/generated";
import { CredentialError } from "../components/credential-error";
import { PasswordForm } from "../components/password-form";
import { PhotoPicker } from "../components/photo-picker";
import { Time } from "../components/time";
import { TotpSetup } from "../components/totp-setup";
import { Button } from "../components/ui/button";
import { Notice } from "../components/ui/notice";
import { TextField } from "../components/ui/text-field";
import { authClient } from "../lib/auth-client";
import { invitationToken } from "../lib/invitation-token";
import { pageTitle } from "../lib/page-title";
import { problemMessage } from "../lib/problems";

export const Route = createFileRoute("/join")({
    head: ({ match }) => ({ meta: [{ title: pageTitle("Join", match.context.store.name) }] }),
    component: Join,
});

type Invitation = InspectInvitationResponse & { token: string };

/**
 * An invitation link is `/join#token=…`: the token never reaches a server log or a Referer, so the
 * page reads it in the browser, once hydrated, and asks the API what it is.
 */
function Join() {
    const { api } = Route.useRouteContext();
    const hydrated = useHydrated();
    const token = hydrated ? invitationToken(window.location.hash) : undefined;
    const [joined, setJoined] = useState(false);
    const inspection = useQuery({
        queryKey: ["invitation", token],
        queryFn: async () => {
            const { data } = await inspectInvitation({
                client: api,
                body: { token: token! },
                throwOnError: true,
            });
            return { ...data, token: token! };
        },
        enabled: token !== undefined && !joined,
        staleTime: Number.POSITIVE_INFINITY,
        retry: false,
    });

    return (
        <main className="mx-auto flex max-w-lg flex-col gap-6 px-4 py-16">
            {joined ? (
                <ChooseSignIn />
            ) : !hydrated || inspection.isLoading ? (
                <p aria-busy="true" className="text-ink-muted">
                    Checking your invitation…
                </p>
            ) : token === undefined ? (
                <Explanation title="Open the link from your invitation">
                    This page needs the link from your invitation email. Open that link, or ask the
                    store's administrator for a new invitation.
                </Explanation>
            ) : inspection.data === undefined ? (
                <Notice tone="danger">{problemMessage(inspection.error)}</Notice>
            ) : (
                <InvitationStep invitation={inspection.data} onJoined={() => setJoined(true)} />
            )}
        </main>
    );
}

function Explanation({ title, children }: { title: string; children: React.ReactNode }) {
    return (
        <section className="flex flex-col gap-3">
            <h1 className="text-2xl font-semibold">{title}</h1>
            <p>{children}</p>
            <Link to="/sign-in" className="text-accent underline underline-offset-4">
                Go to sign-in
            </Link>
        </section>
    );
}

function InvitationStep({
    invitation,
    onJoined,
}: {
    invitation: Invitation;
    onJoined: () => void;
}) {
    switch (invitation.state) {
        case "valid":
            return <JoinForm invitation={invitation} onJoined={onJoined} />;
        case "expired":
            return <ExpiredInvitation invitation={invitation} />;
        case "superseded":
            return (
                <Explanation title="A newer invitation replaced this link">
                    Use the link from your newest invitation email. If you cannot find it, request a
                    sign-in link on the sign-in page: if your address is on the store's list, it
                    brings a fresh invitation.
                </Explanation>
            );
        case "used":
            return (
                <Explanation title="This invitation was already used">
                    You have joined {invitation.storeName}. Sign in instead.
                </Explanation>
            );
        default:
            return (
                <Explanation title="This invitation link no longer works">
                    Ask the store's administrator for a new invitation.
                </Explanation>
            );
    }
}

function ExpiredInvitation({ invitation }: { invitation: Invitation }) {
    const { api } = Route.useRouteContext();
    const [sent, setSent] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const [pending, setPending] = useState(false);
    return (
        <section className="flex flex-col gap-4">
            <h1 className="text-2xl font-semibold">This invitation expired</h1>
            <p>
                Invitations to {invitation.storeName} work for 7 days
                {invitation.expiresAt === null ? (
                    "."
                ) : (
                    <>
                        ; this one expired on <Time value={invitation.expiresAt} />.
                    </>
                )}
            </p>
            {sent ? (
                <Notice tone="success">
                    If {invitation.email ?? "your address"} is still on the store's list, a new
                    invitation is on its way.
                </Notice>
            ) : (
                <Button
                    className="self-start"
                    isPending={pending}
                    onPress={async () => {
                        setPending(true);
                        const { error: failure } = await renewInvitation({
                            client: api,
                            body: { token: invitation.token },
                        });
                        setPending(false);
                        if (failure !== undefined) {
                            setError(problemMessage(failure));
                            return;
                        }
                        setSent(true);
                    }}
                >
                    Send a fresh link
                </Button>
            )}
            {error === null ? null : <Notice tone="danger">{error}</Notice>}
        </section>
    );
}

function JoinForm({ invitation, onJoined }: { invitation: Invitation; onJoined: () => void }) {
    const { api } = Route.useRouteContext();
    const queryClient = useQueryClient();
    const [name, setName] = useState("");
    const [photo, setPhoto] = useState<{ blob: Blob; url: string } | null>(null);
    const [error, setError] = useState<string | null>(null);
    const [pending, setPending] = useState(false);

    async function join() {
        setError(null);
        if (name.trim() === "") {
            setError("Enter your name.");
            return;
        }
        setPending(true);
        const accepted = await acceptInvitation({
            client: api,
            body: { token: invitation.token, name: name.trim() },
        });
        if (accepted.error !== undefined) {
            setPending(false);
            setError(problemMessage(accepted.error));
            return;
        }
        // The link is spent; keep it out of the address bar and the browser's history.
        history.replaceState(null, "", "/join");
        queryClient.clear();
        if (photo !== null) {
            const uploaded = await putMyImage({
                client: api,
                body: photo.blob,
                headers: { "Content-Type": photo.blob.type },
            });
            if (uploaded.error !== undefined) {
                setPending(false);
                setError(
                    `You joined, but your photo was not saved: ${problemMessage(uploaded.error)} You can add one from your profile.`,
                );
                onJoined();
                return;
            }
        }
        setPending(false);
        onJoined();
    }

    return (
        <form
            className="flex flex-col gap-5"
            onSubmit={event => {
                event.preventDefault();
                void join();
            }}
        >
            <header className="flex flex-col gap-2">
                <h1 className="text-2xl font-semibold">Join {invitation.storeName}</h1>
                <p>
                    You were invited as <strong>{invitation.email}</strong>. Members can browse this
                    store's apps and install them on their iPhone.
                </p>
                <p className="text-sm text-ink-muted">
                    Installing an app also needs your iPhone registered with the store operator's
                    Apple developer account. Joining does not register a device; ask the operator.
                </p>
            </header>
            <TextField
                label="Your name"
                autoComplete="name"
                value={name}
                onChange={setName}
                isRequired
            />
            <div className="flex flex-col gap-2">
                <span className="text-sm font-medium">Profile photo (optional)</span>
                {photo === null ? null : (
                    <img
                        src={photo.url}
                        alt="You, as other members will see you"
                        className="size-20 rounded-full object-cover"
                    />
                )}
                <PhotoPicker
                    label={photo === null ? "Choose a photo" : "Choose another photo"}
                    onPick={blob => {
                        if (photo !== null) {
                            URL.revokeObjectURL(photo.url);
                        }
                        setPhoto({ blob, url: URL.createObjectURL(blob) });
                    }}
                />
            </div>
            {error === null ? null : <Notice tone="danger">{error}</Notice>}
            <Button type="submit" className="self-start" isPending={pending}>
                Join
            </Button>
        </form>
    );
}

/** After joining: how to sign in next time. Everything here can also be done from the profile. */
function ChooseSignIn() {
    const { api } = Route.useRouteContext();
    const navigate = useNavigate();
    const [method, setMethod] = useState<"choose" | "passkey-added" | "totp" | "password" | "done">(
        "choose",
    );
    const [error, setError] = useState<unknown>(null);
    const [pending, setPending] = useState(false);
    return (
        <section className="flex flex-col gap-5" aria-labelledby="sign-in-next-time">
            <h1 id="sign-in-next-time" className="text-2xl font-semibold">
                You're in. How will you sign in next time?
            </h1>
            {method === "choose" ? (
                <>
                    <p>
                        A passkey signs you in with your device's lock. You can also use a password
                        with a code from an authenticator app, or skip this and sign in with a link
                        sent to your email address.
                    </p>
                    <div className="flex flex-wrap gap-3">
                        <Button
                            isPending={pending}
                            onPress={async () => {
                                setError(null);
                                setPending(true);
                                const result = await authClient.passkey.addPasskey();
                                setPending(false);
                                if (result?.error) {
                                    setError(result.error);
                                    return;
                                }
                                setMethod("passkey-added");
                            }}
                        >
                            Create a passkey
                        </Button>
                        <Button variant="secondary" onPress={() => setMethod("totp")}>
                            Use a password and an authenticator app
                        </Button>
                    </div>
                    <CredentialError error={error} />
                </>
            ) : null}
            {method === "passkey-added" ? (
                <Notice tone="success">Your passkey is ready.</Notice>
            ) : null}
            {method === "totp" ? (
                <TotpSetup
                    api={api}
                    hasPassword={false}
                    onConfirmed={() => setMethod("password")}
                />
            ) : null}
            {method === "password" ? (
                <>
                    <Notice tone="success">
                        Your authenticator app is set up. Now choose a password.
                    </Notice>
                    <PasswordForm api={api} hasPassword={false} onSaved={() => setMethod("done")} />
                </>
            ) : null}
            {method === "done" ? (
                <Notice tone="success">
                    Your password is ready. Each sign-in with it also asks for a code from your
                    authenticator app.
                </Notice>
            ) : null}
            <Button
                variant={method === "choose" ? "ghost" : "primary"}
                className="self-start"
                onPress={() => void navigate({ to: "/" })}
            >
                {method === "choose" ? "Skip for now" : "Go to the apps"}
            </Button>
        </section>
    );
}
