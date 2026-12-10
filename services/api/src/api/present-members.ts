import type {
    MemberEntry,
    MemberInvitationReceipt,
    MemberProfile,
    ServerContext,
} from "@gotpkg/server-core";

import { getMemberProfile, ServerError } from "@gotpkg/server-core";

import type { Me, Member, MemberInvitationReceipt as WireReceipt } from "./generated/types.gen";

/** A member's image URL, versioned so a changed image gets a new one; null without an image. */
export function memberImageUrl(
    origin: string,
    memberId: string | null,
    image: { updatedAt: Date } | null,
): string | null {
    return memberId === null || image === null
        ? null
        : `${origin}/api/members/${encodeURIComponent(memberId)}/image?v=${image.updatedAt.getTime()}`;
}

/** One or two letters from the name, shown when there is no image. */
export function initials(name: string): string {
    const words = name
        .trim()
        .split(/\s+/u)
        .filter(word => word !== "");
    const letters = words.length > 1 ? [words[0], words.at(-1)] : words.slice(0, 1);
    return letters
        .map(word => Array.from(word ?? "")[0] ?? "")
        .join("")
        .toLocaleUpperCase();
}

/** The signed-in member as GET /api/me answers, refused if they stopped being a member meanwhile. */
export async function me(context: ServerContext, memberId: string): Promise<Me> {
    const profile = await getMemberProfile(context, memberId);
    if (profile === null) {
        throw new ServerError("member.inactive", "This account is no longer an active member.");
    }
    return presentMe(context.config.public.origin, profile);
}

function presentMe(origin: string, profile: MemberProfile): Me {
    return {
        memberId: profile.memberId,
        email: profile.email,
        name: profile.name,
        initials: initials(profile.name),
        imageUrl: memberImageUrl(origin, profile.memberId, profile.image),
        role: profile.role,
        createdAt: profile.createdAt.toISOString(),
        deviceEnrollmentSkipped: profile.deviceEnrollmentSkipped,
    };
}

export function presentMember(origin: string, entry: MemberEntry): Member {
    return {
        email: entry.email,
        state: entry.state,
        role: entry.role,
        memberId: entry.memberId,
        name: entry.name,
        imageUrl: memberImageUrl(origin, entry.memberId, entry.image),
        invitationExpiresAt: entry.invitationExpiresAt?.toISOString() ?? null,
        groups: entry.groups,
        addedAt: entry.addedAt.toISOString(),
    };
}

export function presentInvitationReceipt(
    origin: string,
    receipt: MemberInvitationReceipt,
): WireReceipt {
    return {
        member: presentMember(origin, receipt.entry),
        outcome: receipt.outcome,
        emailSent: receipt.emailSent,
        emailFailure: receipt.emailFailure,
        invitationUrl: receipt.invitationUrl,
    };
}
