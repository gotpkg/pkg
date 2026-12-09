import { type ReactNode, useActionState, useEffect, useState } from "react";

import {
    acceptInvitation,
    inspectInvitation,
    type InspectInvitationResponse,
    putMyImage,
    renewInvitation,
} from "../api/generated";
import { browserApi } from "../lib/browser-api";
import { formatTimestamp } from "../lib/format";
import { invitationToken } from "../lib/invitation-token";
import { problemMessage } from "../lib/problems";
import AddPasskey from "./AddPasskey";
import { PhotoPicker } from "./PhotoPicker";
import { useHydrated } from "./use-hydrated";

type Invitation = InspectInvitationResponse & { token: string };

type Step =
    | { kind: "checking" }
    | { kind: "no-token" }
    | { kind: "failed"; message: string }
    | { kind: "invitation"; invitation: Invitation }
    | { kind: "joined"; photoProblem: string | null };

/**
 * An invitation link is `/join#token=…`: the token never reaches a server log or a Referer, so
 * the page reads it in the browser and asks the API what it is.
 */
export default function JoinFlow() {
    const hydrated = useHydrated();
    const token = hydrated ? invitationToken(location.hash) : undefined;
    const [step, setStep] = useState<Step>({ kind: "checking" });

    useEffect(() => {
        if (token === undefined) {
            return;
        }
        void inspectInvitation({ client: browserApi(), body: { token } }).then(({ data, error }) =>
            setStep(
                data === undefined
                    ? { kind: "failed", message: problemMessage(error) }
                    : { kind: "invitation", invitation: { ...data, token } },
            ),
        );
    }, [token]);

    const view: Step =
        step.kind === "checking" && hydrated && token === undefined ? { kind: "no-token" } : step;
    switch (view.kind) {
        case "checking":
            return (
                <p aria-busy="true" className="muted">
                    Checking your invitation…
                </p>
            );
        case "no-token":
            return (
                <Explanation title="Open the link from your invitation">
                    This page needs the link from your invitation email. Open that link, or ask the
                    server’s administrator for a new invitation.
                </Explanation>
            );
        case "failed":
            return (
                <p className="notice notice-danger" role="alert">
                    {view.message}
                </p>
            );
        case "invitation":
            return (
                <InvitationStep
                    invitation={view.invitation}
                    onJoined={photoProblem => setStep({ kind: "joined", photoProblem })}
                />
            );
        case "joined":
            return <ChooseSignIn photoProblem={view.photoProblem} />;
    }
}

function Explanation({ title, children }: { title: string; children: ReactNode }) {
    return (
        <section className="flex flex-col gap-3">
            <h1 className="page-title">{title}</h1>
            <p className="muted">{children}</p>
            <a className="button button-primary self-start" href="/sign-in">
                Go to sign-in
            </a>
        </section>
    );
}

function InvitationStep({
    invitation,
    onJoined,
}: {
    invitation: Invitation;
    onJoined: (photoProblem: string | null) => void;
}) {
    switch (invitation.state) {
        case "valid":
            return <JoinForm invitation={invitation} onJoined={onJoined} />;
        case "expired":
            return <ExpiredInvitation invitation={invitation} />;
        case "superseded":
            return (
                <Explanation title="A newer invitation replaced this link">
                    Use the link from your newest invitation email. If you can’t find it, request a
                    sign-in link on the sign-in page: if your address is on the server’s list, it
                    brings a fresh invitation.
                </Explanation>
            );
        case "used":
            return (
                <Explanation title="This invitation was already used">
                    You’ve already joined this server. Sign in instead.
                </Explanation>
            );
        default:
            return (
                <Explanation title="This invitation link no longer works">
                    Ask the server’s administrator for a new invitation.
                </Explanation>
            );
    }
}

type Renewal = { kind: "idle" } | { kind: "sent" } | { kind: "failed"; message: string };

function ExpiredInvitation({ invitation }: { invitation: Invitation }) {
    const [renewal, renew, pending] = useActionState(
        async (): Promise<Renewal> => {
            const { error } = await renewInvitation({
                client: browserApi(),
                body: { token: invitation.token },
            });
            return error === undefined
                ? { kind: "sent" }
                : { kind: "failed", message: problemMessage(error) };
        },
        { kind: "idle" },
    );

    return (
        <section className="flex flex-col gap-4">
            <h1 className="page-title">This invitation expired</h1>
            <p className="muted">
                Invitations work for 7 days
                {invitation.expiresAt === null
                    ? "."
                    : `; this one expired on ${formatTimestamp(invitation.expiresAt)}.`}
            </p>
            {renewal.kind === "sent" ? (
                <output className="notice notice-success">
                    If {invitation.email ?? "your address"} is still on the server’s list, a new
                    invitation is on its way.
                </output>
            ) : (
                <form action={renew}>
                    <button className="button button-primary" disabled={pending} type="submit">
                        Send a fresh link
                    </button>
                </form>
            )}
            {renewal.kind === "failed" ? (
                <p className="notice notice-danger" role="alert">
                    {renewal.message}
                </p>
            ) : null}
        </section>
    );
}

type JoinAttempt = { name: string; error: string } | null;

function JoinForm({
    invitation,
    onJoined,
}: {
    invitation: Invitation;
    onJoined: (photoProblem: string | null) => void;
}) {
    const [photo, setPhoto] = useState<{ blob: Blob; url: string } | null>(null);
    // A finished form action resets the form, so a refused attempt hands its name back as the
    // field's default.
    const [attempt, join, pending] = useActionState(
        async (_previous: JoinAttempt, form: FormData): Promise<JoinAttempt> => {
            const field = form.get("name");
            const name = typeof field === "string" ? field.trim() : "";
            if (name === "") {
                return { name, error: "Enter your name." };
            }
            const client = browserApi();
            const accepted = await acceptInvitation({
                client,
                body: { token: invitation.token, name },
            });
            if (accepted.error !== undefined) {
                return { name, error: problemMessage(accepted.error) };
            }
            // The link is spent; keep it out of the address bar and the browser's history.
            history.replaceState(null, "", "/join");
            if (photo === null) {
                onJoined(null);
                return null;
            }
            const uploaded = await putMyImage({
                client,
                body: photo.blob,
                headers: { "Content-Type": photo.blob.type },
            });
            onJoined(
                uploaded.error === undefined
                    ? null
                    : `Your photo wasn’t saved: ${problemMessage(uploaded.error)} You can add one from your account settings.`,
            );
            return null;
        },
        null,
    );

    return (
        <form action={join} className="flex flex-col gap-5">
            <header className="flex flex-col gap-2">
                {/* The invitation is read in the browser, so `location` is this server's. */}
                <h1 className="page-title">Join the pkg server at {location.host}</h1>
                <p>
                    You were invited as <strong>{invitation.email}</strong>. Members get this
                    server’s apps on their iPhone through pkg.
                </p>
                <p className="muted small">
                    Installing an app also needs your iPhone registered with the server operator’s
                    Apple developer account. Joining doesn’t register a device; ask the operator.
                </p>
            </header>
            <div className="field">
                <label className="field-label" htmlFor="join-name">
                    Your name
                </label>
                <input
                    autoComplete="name"
                    className="input"
                    defaultValue={attempt?.name}
                    id="join-name"
                    name="name"
                    required
                />
            </div>
            <div className="flex flex-col gap-2">
                <span className="field-label">Profile photo (optional)</span>
                {photo === null ? null : (
                    <img
                        alt="You, as other members will see you"
                        className="size-20 rounded-full object-cover"
                        src={photo.url}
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
            {attempt === null ? null : (
                <p className="notice notice-danger" role="alert">
                    {attempt.error}
                </p>
            )}
            <button className="button button-primary self-start" disabled={pending} type="submit">
                Join
            </button>
        </form>
    );
}

/** After joining: how to sign in next time. All of it can also be done from the account settings. */
function ChooseSignIn({ photoProblem }: { photoProblem: string | null }) {
    return (
        <section aria-labelledby="sign-in-next-time" className="flex flex-col gap-5">
            <h1 className="page-title" id="sign-in-next-time">
                You’re in. How will you sign in next time?
            </h1>
            {photoProblem === null ? null : (
                <p className="notice notice-danger" role="alert">
                    {photoProblem}
                </p>
            )}
            <p className="muted">
                A passkey signs you in with your device’s lock. You can also use a password with a
                code from an authenticator app, or skip this and sign in with a link sent to your
                email address.
            </p>
            <AddPasskey reload={false} returnTo="/settings/sign-in" />
            <a className="text-link self-start" href="/settings/sign-in">
                Use a password and an authenticator app instead
            </a>
            <a className="button button-secondary self-start" href="/">
                Continue
            </a>
        </section>
    );
}
