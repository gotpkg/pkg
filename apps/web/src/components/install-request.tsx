import { useState } from "react";

import type { InstallationGrant } from "../api/generated";
import { problemMessage } from "../lib/problems";
import { Button } from "./ui/button";
import { Notice } from "./ui/notice";

type RequestState =
    | { step: "idle" }
    | { step: "pending" }
    | { step: "requested"; grant: InstallationGrant; expired: boolean }
    | { step: "failed"; message: string };

// setTimeout fires at once for delays beyond this, so such grants never expire on screen.
const LONGEST_TIMER_MS = 2 ** 31 - 1;

/**
 * Requests an installation grant for one build and hands its `itms-services` URL to iOS. The store
 * cannot see what iOS does next, so this reports a request, never an installation.
 */
export function InstallRequest({
    appName,
    requestGrant,
    handOff,
}: {
    appName: string;
    requestGrant: () => Promise<InstallationGrant>;
    handOff: (itmsServicesUrl: string) => void;
}) {
    const [state, setState] = useState<RequestState>({ step: "idle" });
    const expired = state.step === "requested" && state.expired;

    async function request() {
        setState({ step: "pending" });
        let grant: InstallationGrant;
        try {
            grant = await requestGrant();
        } catch (error) {
            setState({ step: "failed", message: problemMessage(error) });
            return;
        }
        const remaining = Date.parse(grant.expiresAt) - Date.now();
        setState({ step: "requested", grant, expired: remaining <= 0 });
        if (remaining <= 0) {
            return;
        }
        handOff(grant.itmsServicesUrl);
        if (remaining <= LONGEST_TIMER_MS) {
            setTimeout(
                () =>
                    setState(current =>
                        current.step === "requested" && current.grant === grant
                            ? { ...current, expired: true }
                            : current,
                    ),
                remaining,
            );
        }
    }

    return (
        <div className="flex flex-col gap-4">
            {state.step === "requested" && !expired ? null : (
                <Button
                    className="self-start"
                    isPending={state.step === "pending"}
                    onPress={() => void request()}
                >
                    Request installation
                </Button>
            )}
            {state.step === "failed" ? <Notice tone="danger">{state.message}</Notice> : null}
            {state.step === "requested" ? (
                <section
                    aria-labelledby="installation-requested"
                    className="flex flex-col gap-3 rounded-lg border border-border bg-surface p-4"
                >
                    <h3 id="installation-requested" className="text-lg font-semibold">
                        Installation requested
                    </h3>
                    {expired ? (
                        <p>This installation link expired. Request the installation again.</p>
                    ) : (
                        <>
                            <p>
                                iOS asks you to confirm installing {appName}. After you confirm, the
                                app downloads on your Home Screen. This page cannot see whether it
                                finished.
                            </p>
                            <a
                                href={state.grant.itmsServicesUrl}
                                rel="noreferrer"
                                className="self-start text-accent underline underline-offset-4"
                            >
                                Install again
                            </a>
                        </>
                    )}
                    <RecoveryPaths />
                </section>
            ) : null}
        </div>
    );
}

function RecoveryPaths() {
    return (
        <dl className="flex flex-col gap-2 text-sm">
            <dt className="font-medium">Nothing happened</dt>
            <dd className="text-ink-muted">
                Open this page in Safari on the iPhone you want the app on. Other browsers and
                computers cannot install iOS apps.
            </dd>
            <dt className="font-medium">The link expired</dt>
            <dd className="text-ink-muted">
                Installation links work for a few minutes. Request the installation again.
            </dd>
            <dt className="font-medium">iOS says it cannot install the app</dt>
            <dd className="text-ink-muted">
                Most likely this build's provisioning profile does not cover this iPhone. Ask the
                store's operator to register the device and publish a new build. The copy already on
                the iPhone stays as it is.
            </dd>
        </dl>
    );
}
