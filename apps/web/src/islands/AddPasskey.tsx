import { useState } from "react";

import { authClient } from "../lib/auth-client";
import { needsRecentSignIn, problemMessage } from "../lib/problems";
import { useHydrated } from "./use-hydrated";

/**
 * Creates a passkey for the signed-in member with their device's own prompt. When the store wants
 * a recent sign-in first, says so and offers it, coming back to `returnTo`. With `reload`, the page
 * reloads afterwards to list the new passkey.
 */
export default function AddPasskey({ returnTo, reload }: { returnTo: string; reload: boolean }) {
    const hydrated = useHydrated();
    const [state, setState] = useState<"idle" | "pending" | "added">("idle");
    const [error, setError] = useState<unknown>(null);

    async function add() {
        setError(null);
        setState("pending");
        const result = await authClient.passkey.addPasskey();
        if (result?.error) {
            setState("idle");
            setError(result.error);
            return;
        }
        setState("added");
        if (reload) {
            location.replace(location.href);
        }
    }

    return (
        <div className="flex flex-col gap-3">
            <button
                className="button button-primary self-start"
                disabled={!hydrated || state === "pending"}
                onClick={() => void add()}
                type="button"
            >
                {state === "pending" ? "Waiting for your device…" : "Create a passkey"}
            </button>
            {state === "added" ? (
                <output className="notice notice-success">Your passkey is ready.</output>
            ) : null}
            {error === null ? null : needsRecentSignIn(error) ? (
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
                    {problemMessage(error)}
                </p>
            )}
        </div>
    );
}
