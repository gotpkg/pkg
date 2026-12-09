import type { ActiveMember } from "../context";
import { ServerError } from "../errors";
import { memberActor, requireAdministrator } from "../membership/authorization";

/** An automation credential that authenticated a request. */
export interface AutomationCaller {
    readonly id: string;
    /** Null: any app, including new ones. */
    readonly appIds: readonly string[] | null;
    readonly createdBy: string;
}

/** Who may publish: an administrator, or an automation credential scoped to publishing. */
export type Publisher =
    | { readonly kind: "member"; readonly member: ActiveMember }
    | { readonly kind: "automation"; readonly credential: AutomationCaller };

export function requirePublisher(publisher: Publisher): void {
    if (publisher.kind === "member") requireAdministrator(publisher.member);
}

export function publisherActor(publisher: Publisher): string {
    return publisher.kind === "member"
        ? memberActor(publisher.member)
        : `automation:${publisher.credential.id}`;
}

/** Whether the publisher may publish to this app (null: an app the server does not have yet). */
export function mayPublishTo(publisher: Publisher, appId: string | null): boolean {
    if (publisher.kind === "member") return true;
    const { appIds } = publisher.credential;
    return appIds === null || (appId !== null && appIds.includes(appId));
}

export function notInScope(): ServerError {
    return new ServerError(
        "publication.app-not-in-scope",
        "This automation credential may publish only the apps it was issued for.",
    );
}
