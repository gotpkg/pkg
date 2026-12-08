import { useState } from "react";

import { addPassword, changePassword } from "../api/generated";
import type { Client } from "../api/generated/client";
import { newPasswordProblem } from "../lib/password-rules";
import { CredentialError } from "./credential-error";
import { Button } from "./ui/button";
import { Notice } from "./ui/notice";
import { TextField } from "./ui/text-field";

/**
 * Adds a password (the member has none) or changes it. Either way the store signs the member's
 * other sessions out.
 */
export function PasswordForm({
    api,
    hasPassword,
    onSaved,
}: {
    api: Client;
    hasPassword: boolean;
    onSaved: () => void;
}) {
    const [current, setCurrent] = useState("");
    const [password, setPassword] = useState("");
    const [repeated, setRepeated] = useState("");
    const [problem, setProblem] = useState<string | null>(null);
    const [error, setError] = useState<unknown>(null);
    const [pending, setPending] = useState(false);

    async function save() {
        setError(null);
        const invalid = newPasswordProblem(password, repeated);
        setProblem(invalid);
        if (invalid !== null) {
            return;
        }
        setPending(true);
        const { error: failure } = hasPassword
            ? await changePassword({
                  client: api,
                  body: {
                      currentPassword: current,
                      newPassword: password,
                      revokeOtherSessions: true,
                  },
              })
            : await addPassword({ client: api, body: { password } });
        setPending(false);
        if (failure !== undefined) {
            setError(failure);
            return;
        }
        setCurrent("");
        setPassword("");
        setRepeated("");
        onSaved();
    }

    return (
        <form
            className="flex max-w-sm flex-col gap-4"
            onSubmit={event => {
                event.preventDefault();
                void save();
            }}
        >
            {hasPassword ? (
                <TextField
                    label="Current password"
                    type="password"
                    autoComplete="current-password"
                    value={current}
                    onChange={setCurrent}
                    isRequired
                />
            ) : null}
            <TextField
                label="New password"
                type="password"
                autoComplete="new-password"
                description="At least 12 characters."
                value={password}
                onChange={setPassword}
                isRequired
            />
            <TextField
                label="Repeat the new password"
                type="password"
                autoComplete="new-password"
                value={repeated}
                onChange={setRepeated}
                isRequired
            />
            {problem === null ? null : <Notice tone="danger">{problem}</Notice>}
            <CredentialError error={error} />
            <Button type="submit" className="self-start" isPending={pending}>
                {hasPassword ? "Change password" : "Add password"}
            </Button>
        </form>
    );
}
