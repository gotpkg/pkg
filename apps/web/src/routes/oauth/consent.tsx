import { createFileRoute, redirect, useLocation } from "@tanstack/react-router";
import { useState } from "react";

import { Button } from "../../components/ui/button";
import { Notice } from "../../components/ui/notice";
import { authClient } from "../../lib/auth-client";
import { currentMember } from "../../lib/current-member";
import { oauthClientName } from "../../lib/oauth-clients";
import { isAuthorizationRequest } from "../../lib/oauth-continuation";
import { pageTitle } from "../../lib/page-title";
import { problemMessage } from "../../lib/problems";

/**
 * Better Auth's OAuth provider sends every authorization here with its signed request in the query.
 * Allowing it sends the browser to the client's registered callback with a one-time code bound to
 * the client's PKCE challenge; this page never sees a token.
 */
export const Route = createFileRoute("/oauth/consent")({
    beforeLoad: async ({ context, location }) => {
        const me = await currentMember(context);
        if (me === null) {
            throw redirect({ to: "/sign-in", search: { redirect: location.href } });
        }
        return { me };
    },
    head: ({ match }) => ({
        meta: [{ title: pageTitle("Connect pkg", match.context.store.name) }],
    }),
    component: Consent,
});

function Consent() {
    const { me, store } = Route.useRouteContext();
    const location = useLocation();
    const query = new URLSearchParams(location.searchStr);
    const client = oauthClientName(query.get("client_id") ?? "");
    const [state, setState] = useState<"asking" | "pending" | "allowed" | "denied">("asking");
    const [error, setError] = useState<string | null>(null);

    if (!isAuthorizationRequest(location.searchStr)) {
        return (
            <main className="mx-auto flex max-w-md flex-col gap-4 px-4 py-16">
                <h1 className="text-2xl font-semibold">Nothing to approve</h1>
                <p>Start connecting from pkg again.</p>
            </main>
        );
    }

    async function answer(accept: boolean) {
        setError(null);
        setState("pending");
        // `oauthProviderClient` adds this page's signed request, and Better Auth's client follows
        // the answer's redirect to the client's callback.
        const result = await authClient.oauth2.consent({ accept });
        if (result.error) {
            setState("asking");
            setError(problemMessage(result.error));
            return;
        }
        setState(accept ? "allowed" : "denied");
    }

    return (
        <main className="mx-auto flex max-w-md flex-col gap-6 px-4 py-16">
            <h1 className="text-2xl font-semibold">
                Allow {client} to use {store.name}?
            </h1>
            {state === "allowed" ? (
                <Notice tone="success">Allowed. Return to {client} to finish connecting.</Notice>
            ) : state === "denied" ? (
                <Notice>Not allowed. You can close this page.</Notice>
            ) : (
                <>
                    <p>
                        {client} will act as <strong>{me.email}</strong> in {store.name}: it can
                        list the store's apps, request installations, and manage your profile and
                        notifications. You can sign it out at any time from {client}.
                    </p>
                    {error === null ? null : <Notice tone="danger">{error}</Notice>}
                    <div className="flex gap-3">
                        <Button isPending={state === "pending"} onPress={() => void answer(true)}>
                            Allow
                        </Button>
                        <Button
                            variant="secondary"
                            isDisabled={state === "pending"}
                            onPress={() => void answer(false)}
                        >
                            Don't allow
                        </Button>
                    </div>
                </>
            )}
        </main>
    );
}
