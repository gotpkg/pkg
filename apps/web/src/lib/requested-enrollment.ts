import { z } from "zod";

const Requested = z.object({ profileUrl: z.string(), expiresAt: z.string() });

export type RequestedEnrollment = z.infer<typeof Requested>;

const PROFILE_PATH = /^\/api\/me\/device-enrollments\/[^/]+\/profile$/;

/**
 * The device enrollment a flash cookie carried to the page, or null. A cookie is the browser's to
 * set, so the enrollment counts only when its profile is one of this server's own: the page never
 * hands Safari a configuration profile from anywhere else.
 */
export function requestedEnrollment(value: unknown, origin: string): RequestedEnrollment | null {
    const parsed = Requested.safeParse(value);
    if (!parsed.success || !URL.canParse(parsed.data.profileUrl)) {
        return null;
    }
    const profile = new URL(parsed.data.profileUrl);
    const ours =
        profile.origin === new URL(origin).origin &&
        PROFILE_PATH.test(profile.pathname) &&
        profile.search === "";
    return ours ? parsed.data : null;
}
