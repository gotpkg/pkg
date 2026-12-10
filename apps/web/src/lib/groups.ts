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
    if (hasProblemCode(problem, "app.all-members-combined")) {
        return "All members can’t be combined with other groups: it already holds everyone in them.";
    }
    return problemMessage(problem);
}

/** The built-in group's ID, which the API fixes. */
export const ALL_MEMBERS = "all-members";

/**
 * Who may download an app: all members, the members of its custom groups, or administrators
 * alone. An app whose groups include All members is all members', whatever else they include.
 */
export type Audience = "all-members" | "groups" | "administrators";

export function audienceOf(groups: readonly GroupReference[]): Audience {
    if (groups.some(group => group.builtIn)) {
        return "all-members";
    }
    return groups.length === 0 ? "administrators" : "groups";
}

/**
 * The groups an app gets for the audience chosen on its page: All members alone, the checked
 * custom groups, or none. Groups still checked under another choice count for nothing, so All
 * members is never combined with a custom group.
 */
export function audienceGroupIds(
    audience: string,
    checked: readonly string[],
): { groupIds: string[] } | { error: string } {
    switch (audience) {
        case "all-members":
            return { groupIds: [ALL_MEMBERS] };
        case "groups":
            return checked.length === 0
                ? { error: "Check at least one group, or choose another option." }
                : { groupIds: [...checked] };
        case "administrators":
            return { groupIds: [] };
        default:
            return { error: "Choose who can download it." };
    }
}

/**
 * An app's groups after adding it to `group`, and the groups it leaves. All members is never
 * combined with a custom group: adding an app to All members takes it out of its custom groups,
 * and adding an app to a custom group takes it from All members. Otherwise it keeps its groups.
 */
export function groupsAfterAdding(
    current: readonly GroupReference[],
    group: Pick<GroupReference, "id" | "builtIn">,
): { groupIds: string[]; leaves: GroupReference[] } {
    const others = current.filter(other => other.id !== group.id);
    const leaves = others.filter(other => group.builtIn || other.builtIn);
    const keeps = others.filter(other => !leaves.includes(other));
    return { groupIds: [...keeps.map(other => other.id), group.id], leaves };
}

/**
 * Adding an app to `group` or removing it from the group: the app's groups afterwards, and the
 * groups to `ask` the administrator about first, empty when the change can be saved. An addition
 * that takes the app out of other groups asks about those groups; a removal that leaves the app no
 * group asks about the group removed, as the app becomes administrator-only. `agreed` holds the
 * IDs the administrator already agreed to; it answers the question only when it names exactly the
 * groups asked about now, so a question the app's groups changed since is asked again.
 */
export function appGroupChange(
    current: readonly GroupReference[],
    group: Pick<GroupReference, "id" | "builtIn">,
    change: "add" | "remove",
    agreed: readonly string[],
): { groupIds: string[]; ask: GroupReference[] } {
    let groupIds = current.map(other => other.id).filter(id => id !== group.id);
    let question: GroupReference[] = [];
    if (change === "add") {
        const after = groupsAfterAdding(current, group);
        groupIds = after.groupIds;
        question = after.leaves;
    } else if (groupIds.length === 0) {
        question = current.filter(other => other.id === group.id);
    }
    const answered =
        question.length === agreed.length && question.every(other => agreed.includes(other.id));
    return { groupIds, ask: answered ? [] : question };
}
