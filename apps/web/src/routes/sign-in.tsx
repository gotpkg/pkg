import { useQueryClient } from "@tanstack/react-query";
import { createFileRoute, redirect, useLocation, useNavigate } from "@tanstack/react-router";
import { useHydrated } from "@tanstack/react-router";
import { useState } from "react";
import { z } from "zod";

import { Button } from "../components/ui/button";
import { Notice } from "../components/ui/notice";
import { TextField } from "../components/ui/text-field";
import { authClient, isContinuingAuthorization } from "../lib/auth-client";
import { currentMember } from "../lib/current-member";
import { oauthClientName } from "../lib/oauth-clients";
import { authorizationContinuationPath, isAuthorizationRequest } from "../lib/oauth-continuation";
import { pageTitle } from "../lib/page-title";
import { problemMessage } from "../lib/problems";
import { safeRedirectPath } from "../lib/redirect-search";

// A signed authorization request from Better Auth's OAuth provider arrives in the same query; its
// parameters stay in the URL for `oauthProviderClient` to read.
const signInSearch = z.looseObject({
    redirect: z
        .string()
        .optional()
        .catch(undefined)
        .transform(value => (value === undefined ? undefined : safeRedirectPath(value))),
    /** Sign in again although signed in: a credential change needs a recent sign-in. */
    reauthenticate: z.boolean().optional().catch(undefined),
    /** Set by Better Auth when a sign-in link no longer works. */
    error: z.string().optional().catch(undefined),
});

export const Route = createFileRoute("/sign-in")({
    validateSearch: signInSearch,
    beforeLoad: async ({ context, search, location }) => {
        if (search.reauthenticate || isAuthorizationRequest(location.searchStr)) {
            return;
        }
        if ((await currentMember(context)) !== null) {
            throw redirect({ href: search.redirect ?? "/" });
        }
    },
    head: ({ match }) => ({ meta: [{ title: pageTitle("Sign in", match.context.store.name) }] }),
    component: SignIn,
});

function SignIn() {
    const { store } = Route.useRouteContext();
    const { error } = Route.useSearch();
    const location = useLocation();
    const authorization = isAuthorizationRequest(location.searchStr);
    const clientId = new URLSearchParams(location.searchStr).get("client_id") ?? "";
    return (
        <main className="mx-auto flex max-w-md flex-col gap-8 px-4 py-16">
            <header className="flex flex-col gap-2">
                <h1 className="text-2xl font-semibold">Sign in to {store.name}</h1>
                {authorization ? (
                    <p className="text-ink-muted">
                        Sign in to connect {oauthClientName(clientId)} to this store.
                    </p>
                ) : null}
            </header>
            {error === undefined ? null : (
                <Notice tone="danger">
                    That sign-in link has expired or was already used. Request a new one below.
                </Notice>
            )}
            <PasskeySignIn />
            <SignInLink />
            <PasswordSignIn />
        </main>
    );
}

/** Where to go once signed in: the redirect target, unless an authorization request continues. */
function useFinish() {
    const navigate = useNavigate();
    const queryClient = useQueryClient();
    const { redirect: target } = Route.useSearch();
    return async (data: unknown) => {
        if (isContinuingAuthorization(data)) {
            // Better Auth's client is already on its way to the authorization's next step.
            return;
        }
        queryClient.clear();
        await navigate({ href: target ?? "/" });
    };
}

function PasskeySignIn() {
    const finish = useFinish();
    const hydrated = useHydrated();
    const [error, setError] = useState<string | null>(null);
    const [pending, setPending] = useState(false);
    return (
        <section className="flex flex-col gap-3" aria-labelledby="passkey">
            <h2 id="passkey" className="sr-only">
                Passkey
            </h2>
            <Button
                isDisabled={!hydrated}
                isPending={pending}
                onPress={async () => {
                    setError(null);
                    setPending(true);
                    const result = await authClient.signIn.passkey();
                    setPending(false);
                    if (result.error) {
                        setError(problemMessage(result.error));
                        return;
                    }
                    await finish(result.data);
                }}
            >
                Sign in with a passkey
            </Button>
            {error === null ? null : <Notice tone="danger">{error}</Notice>}
        </section>
    );
}

function SignInLink() {
    const hydrated = useHydrated();
    const location = useLocation();
    const { redirect: target } = Route.useSearch();
    const [email, setEmail] = useState("");
    const [sentTo, setSentTo] = useState<string | null>(null);
    const [error, setError] = useState<string | null>(null);
    const [pending, setPending] = useState(false);
    return (
        <section className="flex flex-col gap-3 border-t border-border pt-6" aria-labelledby="link">
            <h2 id="link" className="font-semibold">
                Email me a sign-in link
            </h2>
            <form
                className="flex flex-col gap-3"
                onSubmit={async event => {
                    event.preventDefault();
                    setError(null);
                    setPending(true);
                    const address = email.trim();
                    // The link may open in another browser, which continues the authorization
                    // request from its own callback rather than from this page.
                    const callbackURL =
                        authorizationContinuationPath(location.searchStr) ?? target ?? "/";
                    const result = await authClient.signIn.magicLink({
                        email: address,
                        callbackURL,
                        errorCallbackURL: "/sign-in",
                    });
                    setPending(false);
                    if (result.error) {
                        setError(problemMessage(result.error));
                        return;
                    }
                    setSentTo(address);
                }}
            >
                <TextField
                    label="Email address"
                    type="email"
                    autoComplete="email"
                    value={email}
                    onChange={setEmail}
                    isRequired
                    isDisabled={!hydrated}
                />
                <Button
                    type="submit"
                    variant="secondary"
                    className="self-start"
                    isDisabled={!hydrated}
                    isPending={pending}
                >
                    Email me a link
                </Button>
            </form>
            {sentTo === null ? null : (
                <Notice tone="success">
                    If {sentTo} is on this store's list, a sign-in link is on its way. It works
                    once, for 10 minutes.
                </Notice>
            )}
            {error === null ? null : <Notice tone="danger">{error}</Notice>}
        </section>
    );
}

function PasswordSignIn() {
    const finish = useFinish();
    const hydrated = useHydrated();
    const [step, setStep] = useState<"password" | "code" | "forgot">("password");
    const [email, setEmail] = useState("");
    const [password, setPassword] = useState("");
    const [code, setCode] = useState("");
    const [error, setError] = useState<string | null>(null);
    const [resetSent, setResetSent] = useState(false);
    const [pending, setPending] = useState(false);

    async function signIn() {
        setError(null);
        setPending(true);
        const result = await authClient.signIn.email({ email: email.trim(), password });
        setPending(false);
        if (result.error) {
            setError(problemMessage(result.error));
            return;
        }
        if ("twoFactorRedirect" in result.data && result.data.twoFactorRedirect) {
            setStep("code");
            return;
        }
        // The store always asks for the code after a correct password; a session here would
        // break that rule, so it is not used.
        setError("The store did not ask for your authentication code. Try again.");
    }

    async function verify() {
        setError(null);
        setPending(true);
        const result = await authClient.twoFactor.verifyTotp({ code: code.trim() });
        setPending(false);
        if (result.error) {
            setError(problemMessage(result.error));
            return;
        }
        await finish(result.data);
    }

    async function requestReset() {
        setError(null);
        setPending(true);
        const result = await authClient.requestPasswordReset({
            email: email.trim(),
            redirectTo: "/reset-password",
        });
        setPending(false);
        if (result.error) {
            setError(problemMessage(result.error));
            return;
        }
        setResetSent(true);
    }

    return (
        <section
            className="flex flex-col gap-3 border-t border-border pt-6"
            aria-labelledby="password"
        >
            <h2 id="password" className="font-semibold">
                Sign in with a password
            </h2>
            <form
                className="flex flex-col gap-3"
                onSubmit={event => {
                    event.preventDefault();
                    void (step === "password"
                        ? signIn()
                        : step === "code"
                          ? verify()
                          : requestReset());
                }}
            >
                {step === "code" ? (
                    <TextField
                        label="Authentication code"
                        description="The six-digit code from your authenticator app."
                        inputMode="numeric"
                        autoComplete="one-time-code"
                        value={code}
                        onChange={setCode}
                        isRequired
                    />
                ) : (
                    <TextField
                        label="Your email address"
                        type="email"
                        autoComplete="username"
                        value={email}
                        onChange={setEmail}
                        isRequired
                        isDisabled={!hydrated}
                    />
                )}
                {step === "password" ? (
                    <TextField
                        label="Password"
                        type="password"
                        autoComplete="current-password"
                        value={password}
                        onChange={setPassword}
                        isRequired
                        isDisabled={!hydrated}
                    />
                ) : null}
                {error === null ? null : <Notice tone="danger">{error}</Notice>}
                {resetSent ? (
                    <Notice tone="success">
                        If {email.trim()} belongs to a member with a password, a reset link is on
                        its way.
                    </Notice>
                ) : null}
                <div className="flex flex-wrap items-center gap-3">
                    <Button
                        type="submit"
                        variant="secondary"
                        isDisabled={!hydrated}
                        isPending={pending}
                    >
                        {step === "password"
                            ? "Sign in"
                            : step === "code"
                              ? "Verify code"
                              : "Email me a reset link"}
                    </Button>
                    {step === "password" ? (
                        <Button
                            variant="ghost"
                            size="sm"
                            isDisabled={!hydrated}
                            onPress={() => {
                                setError(null);
                                setStep("forgot");
                            }}
                        >
                            Forgot your password?
                        </Button>
                    ) : null}
                </div>
            </form>
        </section>
    );
}
