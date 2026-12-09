import { useActionState } from "react";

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
    const [error, signIn, pending] = useActionState(async (): Promise<string | null> => {
        const outcome = signInOutcome(await authClient.signIn.passkey());
        switch (outcome.kind) {
            case "signed-in":
                location.assign(target);
                return null;
            case "refused":
                return outcome.message;
            case "needs-code":
                return problemMessage(undefined);
            case "continue":
                return null;
        }
    }, null);

    return (
        <form action={signIn} className="flex flex-col gap-3">
            <button className="button button-primary" disabled={!hydrated || pending} type="submit">
                {pending ? "Waiting for your passkey…" : "Sign in with a passkey"}
            </button>
            {error === null ? null : (
                <p className="notice notice-danger" role="alert">
                    {error}
                </p>
            )}
        </form>
    );
}
