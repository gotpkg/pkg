import { useSuspenseQuery } from "@tanstack/react-query";
import { createFileRoute } from "@tanstack/react-router";

import { listNotificationFailuresOptions } from "../../../api/generated/@tanstack/react-query.gen";
import { Time } from "../../../components/time";
import { pageTitle } from "../../../lib/page-title";

const LIST = { query: { limit: 100 } } as const;

export const Route = createFileRoute("/_member/admin/notifications")({
    loader: ({ context }) =>
        context.queryClient.ensureQueryData(
            listNotificationFailuresOptions({ client: context.api, ...LIST }),
        ),
    head: ({ match }) => ({
        meta: [{ title: pageTitle("Notification failures", match.context.store.name) }],
    }),
    component: NotificationFailures,
});

function NotificationFailures() {
    const { api } = Route.useRouteContext();
    const failures = useSuspenseQuery(listNotificationFailuresOptions({ client: api, ...LIST }));
    return (
        <section className="flex flex-col gap-6" aria-labelledby="failures">
            <header className="flex flex-col gap-2">
                <h1 id="failures" className="text-3xl font-semibold">
                    Notification failures
                </h1>
                <p className="text-ink-muted">
                    New-build notifications APNs refused for good, after retries, or whose device
                    token it no longer accepts. Apple accepting a notification does not prove the
                    iPhone showed it.
                </p>
            </header>
            {failures.data.items.length === 0 ? (
                <p className="text-ink-muted">No failed notifications.</p>
            ) : (
                <table className="w-full text-left text-sm">
                    <thead>
                        <tr className="border-b border-border">
                            <th className="py-2 font-medium">Member</th>
                            <th className="py-2 font-medium">Problem</th>
                            <th className="py-2 font-medium">Attempts</th>
                            <th className="py-2 font-medium">When</th>
                        </tr>
                    </thead>
                    <tbody>
                        {failures.data.items.map(failure => (
                            <tr key={failure.id} className="border-b border-border">
                                <td className="py-2">
                                    {failure.member.name}{" "}
                                    <span className="text-ink-muted">{failure.member.email}</span>
                                </td>
                                <td className="py-2">
                                    {failure.state === "token-invalidated"
                                        ? "The device token is no longer valid"
                                        : (failure.lastError ?? "Delivery failed")}
                                    <span className="text-ink-muted"> ({failure.environment})</span>
                                </td>
                                <td className="py-2">{failure.attempts}</td>
                                <td className="py-2">
                                    <Time value={failure.updatedAt} />
                                </td>
                            </tr>
                        ))}
                    </tbody>
                </table>
            )}
        </section>
    );
}
