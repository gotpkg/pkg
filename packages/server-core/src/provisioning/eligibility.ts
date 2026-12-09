import type { Role, ServerContext } from "../context";

export interface EligibleMember {
    readonly memberId: string;
    readonly role: Role;
}

/** Which apps an active member may download, as provisioning decides who a build must cover. */
export interface AppEligibility {
    mayDownload(member: EligibleMember, appId: string): boolean;
}

/**
 * The one place provisioning asks who may download what. Every active member may download every
 * app, so every current build should cover every enabled device; per-app permissions plug in here.
 */
export async function loadAppEligibility(_context: ServerContext): Promise<AppEligibility> {
    return { mayDownload: () => true };
}
