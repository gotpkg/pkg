import type { App, Group, GroupApp, GroupReference } from "../api/generated";
import { formatCount, formatList } from "./format";
import { hasProblemCode, problemMessage } from "./problems";

/**
 * An app's groups. The API gives them to administrators only, and only administrators open the
 * pages that show them, so an app without them is a bug.
 */
export function appGroups(app: Pick<App, "id" | "groups">): GroupReference[] {
    if (app.groups === null) {
        throw new Error(`The API gave an administrator no groups for app ${app.id}.`);
    }
    return app.groups;
}

/**
 * Who may download an app with these groups: everyone with All members, the members of any one of
 * its groups, or, with none, administrators alone.
 */
export function audienceLabel(groups: readonly GroupReference[]): string {
    if (groups.some(group => group.builtIn)) {
        return "All members";
    }
    return groups.length === 0 ? "Administrators only" : groups.map(group => group.name).join(", ");
}

/** The same, as a sentence about the app. */
export function audienceSentence(groups: readonly GroupReference[], appName: string): string {
    if (groups.some(group => group.builtIn)) {
        return `All members can see and download ${appName}.`;
    }
    if (groups.length === 0) {
        return `Only administrators can see and download ${appName}.`;
    }
    const names = formatList(
        groups.map(group => group.name),
        "or",
    );
    return `Members of ${names} can see and download ${appName}.`;
}

/** "3 addresses · 2 apps". */
export function groupSize(group: Pick<Group, "memberCount" | "appCount">): string {
    return `${formatCount(group.memberCount, "address", "addresses")} · ${formatCount(group.appCount, "app", "apps")}`;
}

/** What deleting a group would do to its apps, in sentences for the confirmation. */
export function deletionWarning(apps: readonly GroupApp[]): string[] {
    if (apps.length === 0) {
        return ["No app names it, so no one loses an app."];
    }
    const sentences = [
        `It’s removed from ${formatCount(apps.length, "app", "apps")}. Members who could download them only through this group lose them at once.`,
    ];
    const left = apps.filter(app => app.soleGroup).map(app => app.name);
    if (left.length > 0) {
        const one = left.length === 1;
        sentences.push(
            `It’s the only group of ${formatList(left)}, which ${one ? "becomes" : "become"} available to administrators only. ${one ? "It doesn’t" : "They don’t"} fall back to All members.`,
        );
    }
    return sentences;
}

/** What deleting a group did: its name, and the apps it left to administrators alone. */
export interface GroupDeletion {
    name: string;
    administratorOnly: string[];
}

export function deletionReport({ name, administratorOnly }: GroupDeletion): string {
    if (administratorOnly.length === 0) {
        return `${name} was deleted.`;
    }
    const verb = administratorOnly.length === 1 ? "is" : "are";
    return `${name} was deleted. ${formatList(administratorOnly)} ${verb} now available to administrators only.`;
}

/**
 * A sentence for the API's refusal of a change to groups, a member's groups or an app's groups.
 * `address` is the address the change was about.
 */
export function groupRefusal(problem: unknown, address = "This address"): string {
    if (hasProblemCode(problem, "group.name-taken")) {
        return "Another group already has this name. Names must differ by more than capitalization.";
    }
    if (hasProblemCode(problem, "member.not-found")) {
        return `${address} isn’t on the allow list. Add it under Members first.`;
    }
    if (hasProblemCode(problem, "member.disabled")) {
        return `${address} was removed from the server, so it can’t be in a group.`;
    }
    if (hasProblemCode(problem, "group.unknown")) {
        return "A group you chose no longer exists. Choose again.";
    }
    if (hasProblemCode(problem, "app.all-members-required")) {
        return "pkg must keep All members: members install every other app through it.";
    }
    return problemMessage(problem);
}
