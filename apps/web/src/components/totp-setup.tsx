import { useState } from "react";

import { postAuthTwoFactorEnable, postAuthTwoFactorVerifyTotp } from "../api/generated";
import type { Client } from "../api/generated/client";
import { totpSetupKey } from "../lib/totp";
import { CredentialError } from "./credential-error";
import { QrCode } from "./qr-code";
import { Button } from "./ui/button";
import { TextField } from "./ui/text-field";

/**
 * Enrolls an authenticator app: the store issues a secret, the member adds it to the app by QR
 * code or setup key, and confirms it with a code. Password sign-in needs this first. A member who
 * already has a password confirms it before the store issues a secret.
 */
export function TotpSetup({
    api,
    hasPassword,
    onConfirmed,
}: {
    api: Client;
    hasPassword: boolean;
    onConfirmed: () => void;
}) {
    const [password, setPassword] = useState("");
    const [uri, setUri] = useState<string | null>(null);
    const [code, setCode] = useState("");
    const [error, setError] = useState<unknown>(null);
    const [pending, setPending] = useState(false);

    async function start() {
        setError(null);
        setPending(true);
        const { data, error: failure } = await postAuthTwoFactorEnable({
            client: api,
            body: hasPassword ? { password } : {},
        });
        setPending(false);
        if (failure !== undefined || data?.totpURI === undefined) {
            setError(failure ?? { message: "The store did not return an authenticator secret." });
            return;
        }
        setUri(data.totpURI);
    }

    async function confirm() {
        setError(null);
        setPending(true);
        const { error: failure } = await postAuthTwoFactorVerifyTotp({
            client: api,
            body: { code: code.trim() },
        });
        setPending(false);
        if (failure !== undefined) {
            setError(failure);
            return;
        }
        onConfirmed();
    }

    if (uri === null) {
        return (
            <div className="flex max-w-sm flex-col gap-3">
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
                <Button
                    variant="secondary"
                    className="self-start"
                    isPending={pending}
                    onPress={() => void start()}
                >
                    Set up an authenticator app
                </Button>
                <CredentialError error={error} />
            </div>
        );
    }
    return (
        <form
            className="flex flex-col gap-4"
            onSubmit={event => {
                event.preventDefault();
                void confirm();
            }}
        >
            <p className="text-sm">
                Scan this code with your authenticator app, or enter the setup key by hand. Then
                type the six-digit code the app shows.
            </p>
            <QrCode text={uri} label="QR code for your authenticator app" />
            <p className="text-sm">
                Setup key: <code className="font-mono">{totpSetupKey(uri)}</code>
            </p>
            <a href={uri} className="self-start text-sm text-accent underline underline-offset-4">
                Open in an authenticator app on this device
            </a>
            <TextField
                label="Code from the app"
                value={code}
                onChange={setCode}
                inputMode="numeric"
                autoComplete="one-time-code"
                isRequired
            />
            <CredentialError error={error} />
            <Button type="submit" className="self-start" isPending={pending}>
                Confirm
            </Button>
        </form>
    );
}
