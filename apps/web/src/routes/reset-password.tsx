import { createFileRoute, Link, useHydrated } from "@tanstack/react-router";
import { useState } from "react";
import { z } from "zod";

import { Button } from "../components/ui/button";
import { Notice } from "../components/ui/notice";
import { TextField } from "../components/ui/text-field";
import { authClient } from "../lib/auth-client";
import { pageTitle } from "../lib/page-title";
import { newPasswordProblem } from "../lib/password-rules";
import { problemMessage } from "../lib/problems";

// Better Auth sends the reset link here with `?token=…`, or with `?error=…` when the link is no
// longer valid.
const resetSearch = z.object({
    token: z.string().optional().catch(undefined),
    error: z.string().optional().catch(undefined),
});

export const Route = createFileRoute("/reset-password")({
    validateSearch: resetSearch,
    head: ({ match }) => ({
        meta: [{ title: pageTitle("Reset your password", match.context.store.name) }],
    }),
    component: ResetPassword,
});

function ResetPassword() {
    const { token, error: linkError } = Route.useSearch();
    const hydrated = useHydrated();
    const [password, setPassword] = useState("");
    const [repeated, setRepeated] = useState("");
    const [error, setError] = useState<string | null>(null);
    const [done, setDone] = useState(false);
    const [pending, setPending] = useState(false);

    if (token === undefined || linkError !== undefined) {
        return (
            <main className="mx-auto flex max-w-md flex-col gap-4 px-4 py-16">
                <h1 className="text-2xl font-semibold">This reset link does not work</h1>
                <p>It expired or was already used. Request a new one on the sign-in page.</p>
                <Link to="/sign-in" className="text-accent underline underline-offset-4">
                    Go to sign-in
                </Link>
            </main>
        );
    }
    return (
        <main className="mx-auto flex max-w-md flex-col gap-6 px-4 py-16">
            <h1 className="text-2xl font-semibold">Reset your password</h1>
            {done ? (
                <>
                    <Notice tone="success">
                        Your password was changed and every session was signed out. Sign in with the
                        new password and a code from your authenticator app.
                    </Notice>
                    <Link to="/sign-in" className="text-accent underline underline-offset-4">
                        Go to sign-in
                    </Link>
                </>
            ) : (
                <form
                    className="flex flex-col gap-4"
                    onSubmit={async event => {
                        event.preventDefault();
                        const invalid = newPasswordProblem(password, repeated);
                        setError(invalid);
                        if (invalid !== null) {
                            return;
                        }
                        setPending(true);
                        const result = await authClient.resetPassword({
                            newPassword: password,
                            token,
                        });
                        setPending(false);
                        if (result.error) {
                            setError(problemMessage(result.error));
                            return;
                        }
                        setDone(true);
                    }}
                >
                    <p className="text-sm text-ink-muted">
                        Your authenticator app stays as it is; signing in still asks for its code.
                    </p>
                    <TextField
                        label="New password"
                        type="password"
                        autoComplete="new-password"
                        description="At least 12 characters."
                        value={password}
                        onChange={setPassword}
                        isRequired
                        isDisabled={!hydrated}
                    />
                    <TextField
                        label="Repeat the new password"
                        type="password"
                        autoComplete="new-password"
                        value={repeated}
                        onChange={setRepeated}
                        isRequired
                        isDisabled={!hydrated}
                    />
                    {error === null ? null : <Notice tone="danger">{error}</Notice>}
                    <Button
                        type="submit"
                        className="self-start"
                        isPending={pending}
                        isDisabled={!hydrated}
                    >
                        Set new password
                    </Button>
                </form>
            )}
        </main>
    );
}
