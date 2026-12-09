import { useActionState } from "react";

import { authClient } from "../lib/auth-client";
import { needsRecentSignIn, problemMessage } from "../lib/problems";
import { useHydrated } from "./use-hydrated";

type Added = { kind: "idle" } | { kind: "added" } | { kind: "failed"; error: unknown };

/**
 * Creates a passkey for the signed-in member with their device's own prompt. When the server wants
 * a recent sign-in first, says so and offers it, coming back to `returnTo`. With `reload`, the page
 * reloads afterwards to list the new passkey.
 */
export default function AddPasskey({ returnTo, reload }: { returnTo: string; reload: boolean }) {
    const hydrated = useHydrated();
    const [result, add, pending] = useActionState(
        async (): Promise<Added> => {
            const outcome = await authClient.passkey.addPasskey();
            if (outcome?.error) {
                return { kind: "failed", error: outcome.error };
            }
            if (reload) {
                location.replace(location.href);
            }
            return { kind: "added" };
        },
        { kind: "idle" },
    );

    return (
        <form action={add} className="flex flex-col gap-3">
            <button
                className="button button-primary self-start"
                disabled={!hydrated || pending}
                type="submit"
            >
                {pending ? "Waiting for your device…" : "Create a passkey"}
            </button>
            {result.kind === "added" ? (
                <output className="notice notice-success">Your passkey is ready.</output>
            ) : null}
            {result.kind !== "failed" ? null : needsRecentSignIn(result.error) ? (
                <p className="notice notice-danger" role="alert">
                    For your security, sign in again before changing how you sign in.{" "}
                    <a
                        className="text-link"
                        href={`/sign-in?${new URLSearchParams({ reauthenticate: "true", redirect: returnTo })}`}
                    >
                        Sign in again
                    </a>
                </p>
            ) : (
                <p className="notice notice-danger" role="alert">
                    {problemMessage(result.error)}
                </p>
            )}
        </form>
    );
}
