import { useQueryClient, useInfiniteQuery } from "@tanstack/react-query";
import { createFileRoute } from "@tanstack/react-router";
import { useState } from "react";

import type { Member, MemberInvitationReceipt } from "../../../api/generated";
import { putMember, removeMember, updateMember } from "../../../api/generated";
import { listMembersInfiniteOptions } from "../../../api/generated/@tanstack/react-query.gen";
import type { Client } from "../../../api/generated/client";
import { CopyButton } from "../../../components/copy-button";
import { Time } from "../../../components/time";
import { Button } from "../../../components/ui/button";
import { ConfirmButton } from "../../../components/ui/confirm-dialog";
import { Notice } from "../../../components/ui/notice";
import { RadioGroup } from "../../../components/ui/radio-group";
import { TextField } from "../../../components/ui/text-field";
import { pageTitle } from "../../../lib/page-title";
import { cursorPages } from "../../../lib/pagination";
import { hasProblemCode, problemMessage } from "../../../lib/problems";

export const Route = createFileRoute("/_member/admin/members")({
    loader: ({ context }) =>
        context.queryClient.ensureInfiniteQueryData({
            ...listMembersInfiniteOptions({ client: context.api }),
            ...cursorPages({}),
        }),
    head: ({ match }) => ({ meta: [{ title: pageTitle("Members", match.context.store.name) }] }),
    component: Members,
});

type Role = "member" | "administrator";
type Delivery = "email" | "link";

const STATES: Record<string, string> = {
    invited: "Invited",
    active: "Active",
    disabled: "Disabled",
};

/** Feedback for an invitation: whether the email went out, or the link to copy. */
function ReceiptNotice({ receipt }: { receipt: MemberInvitationReceipt }) {
    const email = receipt.member.email;
    if (receipt.outcome === "already-active") {
        return <Notice>{email} has already joined; no invitation was sent.</Notice>;
    }
    if (receipt.invitationUrl !== null) {
        return (
            <Notice tone="success">
                <div className="flex flex-col gap-2">
                    <span>
                        Invitation link for {email}. It works once, for 7 days, and replaces any
                        earlier link. Send it privately.
                    </span>
                    <code className="font-mono text-xs break-all">{receipt.invitationUrl}</code>
                    <span>
                        <CopyButton text={receipt.invitationUrl} label="Copy link" />
                    </span>
                </div>
            </Notice>
        );
    }
    if (receipt.emailSent) {
        return <Notice tone="success">Invitation emailed to {email}.</Notice>;
    }
    return (
        <Notice tone="danger">
            {email} is on the list, but the invitation email was not sent
            {receipt.emailFailure === null ? "." : `: ${receipt.emailFailure}.`} Copy a link
            instead.
        </Notice>
    );
}

function Members() {
    const { api, me } = Route.useRouteContext();
    const members = useInfiniteQuery({
        ...listMembersInfiniteOptions({ client: api }),
        ...cursorPages({}),
    });
    const [receipt, setReceipt] = useState<MemberInvitationReceipt | null>(null);
    const items = (members.data?.pages ?? []).flatMap(page => page.items);
    return (
        <section className="flex flex-col gap-8" aria-labelledby="members">
            <header className="flex flex-col gap-2">
                <h1 id="members" className="text-3xl font-semibold">
                    Members
                </h1>
                <p className="text-ink-muted">
                    Only addresses on this list can join. Every member can browse and install every
                    app; administrators also publish, withdraw builds and manage this list.
                </p>
            </header>
            <AddMember api={api} onReceipt={setReceipt} />
            {receipt === null ? null : <ReceiptNotice receipt={receipt} />}
            <ul className="divide-y divide-border rounded-lg border border-border bg-surface">
                {items.map(member => (
                    <li key={member.email} className="px-4 py-3">
                        <MemberRow
                            member={member}
                            api={api}
                            isSelf={member.memberId === me.memberId}
                            onReceipt={setReceipt}
                        />
                    </li>
                ))}
            </ul>
            {members.hasNextPage ? (
                <Button
                    variant="secondary"
                    className="self-start"
                    isPending={members.isFetchingNextPage}
                    onPress={() => void members.fetchNextPage()}
                >
                    Show more members
                </Button>
            ) : null}
        </section>
    );
}

function AddMember({
    api,
    onReceipt,
}: {
    api: Client;
    onReceipt: (receipt: MemberInvitationReceipt | null) => void;
}) {
    const queryClient = useQueryClient();
    const [email, setEmail] = useState("");
    const [role, setRole] = useState<Role>("member");
    const [delivery, setDelivery] = useState<Delivery>("email");
    const [error, setError] = useState<string | null>(null);
    const [pending, setPending] = useState(false);
    return (
        <form
            aria-labelledby="add-member"
            className="flex flex-col gap-4 rounded-lg border border-border bg-surface p-4"
            onSubmit={async event => {
                event.preventDefault();
                setError(null);
                onReceipt(null);
                setPending(true);
                const { data, error: failure } = await putMember({
                    client: api,
                    path: { email: email.trim() },
                    body: { role, delivery },
                });
                setPending(false);
                if (data === undefined) {
                    setError(problemMessage(failure));
                    return;
                }
                setEmail("");
                onReceipt(data);
                await queryClient.invalidateQueries();
            }}
        >
            <h2 id="add-member" className="font-semibold">
                Add an address
            </h2>
            <TextField
                label="Email address"
                type="email"
                value={email}
                onChange={setEmail}
                isRequired
                description="Adding an address that is already listed sends its invitation again."
            />
            <RadioGroup
                label="Role"
                value={role}
                onChange={setRole}
                options={[
                    { value: "member", label: "Member" },
                    { value: "administrator", label: "Administrator" },
                ]}
            />
            <RadioGroup
                label="Invitation"
                value={delivery}
                onChange={setDelivery}
                options={[
                    { value: "email", label: "Email it" },
                    { value: "link", label: "Give me a link to copy" },
                ]}
            />
            {error === null ? null : <Notice tone="danger">{error}</Notice>}
            <Button type="submit" className="self-start" isPending={pending}>
                Add
            </Button>
        </form>
    );
}

function MemberRow({
    member,
    api,
    isSelf,
    onReceipt,
}: {
    member: Member;
    api: Client;
    isSelf: boolean;
    onReceipt: (receipt: MemberInvitationReceipt | null) => void;
}) {
    const queryClient = useQueryClient();
    const [error, setError] = useState<string | null>(null);
    const otherRole: Role = member.role === "administrator" ? "member" : "administrator";

    async function act(action: () => Promise<{ data?: unknown; error?: unknown }>) {
        setError(null);
        onReceipt(null);
        const { data, error: failure } = await action();
        if (failure !== undefined) {
            setError(
                hasProblemCode(failure, "member.last-administrator")
                    ? "This is the store's last administrator. Make someone else an administrator first."
                    : problemMessage(failure),
            );
        } else if (isReceipt(data)) {
            onReceipt(data);
        }
        await queryClient.invalidateQueries();
    }

    const invite = (delivery: Delivery) =>
        act(() => putMember({ client: api, path: { email: member.email }, body: { delivery } }));

    return (
        <div className="flex flex-col gap-2">
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                <span className="font-medium">{member.email}</span>
                {member.name === null ? null : (
                    <span className="text-ink-muted">{member.name}</span>
                )}
                <span className="rounded-full bg-surface-muted px-2.5 py-0.5 text-xs">
                    {STATES[member.state] ?? member.state}
                </span>
                <span className="rounded-full bg-surface-muted px-2.5 py-0.5 text-xs">
                    {member.role === "administrator" ? "Administrator" : "Member"}
                </span>
                {member.invitationExpiresAt === null || member.state !== "invited" ? null : (
                    <span className="text-xs text-ink-muted">
                        invitation expires <Time value={member.invitationExpiresAt} />
                    </span>
                )}
            </div>
            <div className="flex flex-wrap gap-2">
                {member.state === "invited" ? (
                    <>
                        <Button variant="secondary" size="sm" onPress={() => void invite("email")}>
                            Resend invitation
                        </Button>
                        <ConfirmButton
                            label="Copy a new link"
                            title={`Create a new invitation link for ${member.email}?`}
                            confirmLabel="Create link"
                            onConfirm={() => void invite("link")}
                        >
                            <p>
                                The new link replaces the earlier invitation, which stops working.
                            </p>
                        </ConfirmButton>
                    </>
                ) : null}
                {member.state === "disabled" ? null : (
                    <Button
                        variant="secondary"
                        size="sm"
                        onPress={() =>
                            void act(() =>
                                updateMember({
                                    client: api,
                                    path: { email: member.email },
                                    body: { role: otherRole },
                                }),
                            )
                        }
                    >
                        {otherRole === "administrator" ? "Make administrator" : "Make member"}
                    </Button>
                )}
                {member.state === "disabled" ? null : (
                    <ConfirmButton
                        label="Remove"
                        title={`Remove ${member.email}?`}
                        confirmLabel="Remove"
                        onConfirm={() =>
                            void act(() =>
                                removeMember({ client: api, path: { email: member.email } }),
                            )
                        }
                    >
                        {member.state === "invited" ? (
                            <p>The invitation stops working.</p>
                        ) : (
                            <p>
                                {isSelf ? "You will be signed out. " : ""}The account is disabled:
                                its sessions, pkg sign-ins, update credentials, installation links
                                and notification subscriptions are revoked. Apps already on their
                                devices stay installed.
                            </p>
                        )}
                    </ConfirmButton>
                )}
            </div>
            {error === null ? null : <Notice tone="danger">{error}</Notice>}
        </div>
    );
}

function isReceipt(data: unknown): data is MemberInvitationReceipt {
    return typeof data === "object" && data !== null && "outcome" in data && "member" in data;
}
