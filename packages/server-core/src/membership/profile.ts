import { and, eq } from "drizzle-orm";

import type { Role, ServerContext } from "../context";
import { user } from "../db/auth-schema";
import { allowList, profileImages } from "../db/membership";
import { ServerError } from "../errors";
import { type ImageType, sanitizeImage } from "../images/sanitize";
import { collectBytes } from "../streams/streams";
import { newId } from "../tokens";

export interface ProfileImage {
    readonly contentType: ImageType;
    readonly size: number;
    readonly updatedAt: Date;
}

export interface MemberProfile {
    readonly memberId: string;
    readonly email: string;
    readonly name: string;
    readonly role: Role;
    readonly createdAt: Date;
    readonly image: ProfileImage | null;
    /** The member said their iPhone is already registered, so the website skips enrollment. */
    readonly deviceEnrollmentSkipped: boolean;
}

/** One or two letters from a name, shown in place of a missing image. */
export function initialsOf(name: string): string {
    const words = name
        .trim()
        .split(/\s+/)
        .filter(word => word !== "");
    const first = words[0];
    const last = words.length > 1 ? words.at(-1) : undefined;
    const initial = (word: string | undefined) => {
        const codePoint = word?.codePointAt(0);
        return codePoint === undefined ? "" : String.fromCodePoint(codePoint).toUpperCase();
    };
    return initial(first) + initial(last);
}

/** An active member's own profile, or null when the account is not active. */
export async function getMemberProfile(
    context: ServerContext,
    memberId: string,
): Promise<MemberProfile | null> {
    const [row] = await context.persistence.db
        .select({
            memberId: user.id,
            email: allowList.email,
            name: user.name,
            role: allowList.role,
            createdAt: user.createdAt,
            deviceEnrollmentSkipped: allowList.deviceEnrollmentSkipped,
            contentType: profileImages.contentType,
            size: profileImages.size,
            updatedAt: profileImages.updatedAt,
        })
        .from(allowList)
        .innerJoin(user, eq(user.id, allowList.memberId))
        .leftJoin(profileImages, eq(profileImages.memberId, user.id))
        .where(and(eq(allowList.memberId, memberId), eq(allowList.state, "active")));
    if (!row) return null;
    const { contentType, size, updatedAt, ...profile } = row;
    return {
        ...profile,
        image: contentType && size !== null && updatedAt ? { contentType, size, updatedAt } : null,
    };
}

async function activeProfile(context: ServerContext, memberId: string): Promise<MemberProfile> {
    const profile = await getMemberProfile(context, memberId);
    if (!profile) throw new ServerError("member.not-found", "No active member has this ID.");
    return profile;
}

export async function renameMember(
    context: ServerContext,
    memberId: string,
    name: string,
): Promise<MemberProfile> {
    const trimmed = name.trim();
    if (trimmed === "" || trimmed.length > 100) {
        throw new ServerError("member.name-required", "Enter a name of 1 to 100 characters.");
    }
    await activeProfile(context, memberId);
    await context.persistence.db
        .update(user)
        .set({ name: trimmed, updatedAt: context.clock.now() })
        .where(eq(user.id, memberId));
    return activeProfile(context, memberId);
}

export async function setDeviceEnrollmentSkipped(
    context: ServerContext,
    memberId: string,
    skipped: boolean,
): Promise<MemberProfile> {
    await activeProfile(context, memberId);
    await context.persistence.db
        .update(allowList)
        .set({ deviceEnrollmentSkipped: skipped, updatedAt: context.clock.now() })
        .where(and(eq(allowList.memberId, memberId), eq(allowList.state, "active")));
    return activeProfile(context, memberId);
}

/** Replaces the member's image with the upload, its metadata removed. */
export async function setProfileImage(
    context: ServerContext,
    memberId: string,
    upload: { readonly length: number; readonly body: ReadableStream<Uint8Array> },
): Promise<ProfileImage> {
    const { limits } = context.config;
    const tooLarge = () =>
        new ServerError(
            "image.too-large",
            `The image is larger than ${limits.profileImageMaxBytes} bytes.`,
        );
    if (upload.length > limits.profileImageMaxBytes) throw tooLarge();
    await activeProfile(context, memberId);
    const bytes = await collectBytes(
        upload.body,
        Math.min(upload.length, limits.profileImageMaxBytes),
    ).catch((error: unknown) => {
        throw error instanceof RangeError ? tooLarge() : error;
    });
    const image = sanitizeImage(bytes, {
        formats: ["image/jpeg", "image/png"],
        maxBytes: limits.profileImageMaxBytes,
        maxDimension: limits.imageMaxDimension,
    });
    const storageKey = `profile-images/${memberId}/${newId(context.random, "img")}`;
    await context.storage.put(storageKey, image.bytes);
    const [old] = await context.persistence.db
        .select()
        .from(profileImages)
        .where(eq(profileImages.memberId, memberId));
    const row = {
        contentType: image.contentType,
        size: image.bytes.length,
        storageKey,
        updatedAt: context.clock.now(),
    };
    await context.persistence.db
        .insert(profileImages)
        .values({ memberId, ...row })
        .onConflictDoUpdate({ target: profileImages.memberId, set: row });
    if (old) await context.storage.delete(old.storageKey);
    return { contentType: row.contentType, size: row.size, updatedAt: row.updatedAt };
}

export async function removeProfileImage(context: ServerContext, memberId: string): Promise<void> {
    const [old] = await context.persistence.db
        .select()
        .from(profileImages)
        .where(eq(profileImages.memberId, memberId));
    if (!old) return;
    await context.persistence.db.delete(profileImages).where(eq(profileImages.memberId, memberId));
    await context.storage.delete(old.storageKey);
}

/** An active member's image for other signed-in members of this server. */
export async function readProfileImage(
    context: ServerContext,
    memberId: string,
): Promise<{ contentType: ImageType; size: number; body: ReadableStream<Uint8Array> }> {
    await activeProfile(context, memberId);
    const [image] = await context.persistence.db
        .select()
        .from(profileImages)
        .where(eq(profileImages.memberId, memberId));
    const body = image ? await context.storage.get(image.storageKey) : null;
    if (!image || !body)
        throw new ServerError("image.not-found", "This member has no profile image.");
    return { contentType: image.contentType, size: image.size, body };
}
