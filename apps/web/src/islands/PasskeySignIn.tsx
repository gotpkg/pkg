import { useState } from "react";

import { authClient } from "../lib/auth-client";
import { problemMessage } from "../lib/problems";
import { signInOutcome } from "../lib/sign-in-outcome";
import { useHydrated } from "./use-hydrated";

/**
 * "Sign in with a passkey": the WebAuthn ceremony runs in the browser. Signing in on a login page
 * that carries an authorization request continues it; Better Auth's client follows that itself.
 */
export default function PasskeySignIn({ target }: { target: string }) {
    const hydrated = useHydrated();
    const [pending, setPending] = useState(false);
    const [error, setError] = useState<string | null>(null);

    async function signIn() {
        setError(null);
        setPending(true);
        const outcome = signInOutcome(await authClient.signIn.passkey());
        if (outcome.kind === "signed-in") {
            location.assign(target);
            return;
        }
        setPending(false);
        if (outcome.kind === "refused") {
            setError(outcome.message);
        } else if (outcome.kind === "needs-code") {
            setError(problemMessage(undefined));
        }
    }

    return (
        <>
            <button
                className="button button-primary"
                disabled={!hydrated || pending}
                onClick={() => void signIn()}
                type="button"
            >
                {pending ? "Waiting for your passkey…" : "Sign in with a passkey"}
            </button>
            {error === null ? null : (
                <p className="notice notice-danger" role="alert">
                    {error}
                </p>
            )}
        </>
    );
}
