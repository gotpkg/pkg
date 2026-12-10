import { describe, expect, test } from "vitest";

import {
    appGroupChange,
    appGroups,
    audienceGroupIds,
    audienceLabel,
    audienceOf,
    audienceSentence,
    deletionReport,
    deletionWarning,
    groupRefusal,
    groupsAfterAdding,
    groupSize,
} from "./groups";

const ALL_MEMBERS = { id: "all-members", name: "All members", builtIn: true };
const FAMILY = { id: "g1", name: "Family", builtIn: false };
const TESTERS = { id: "g2", name: "Beta Testers", builtIn: false };

describe("an app's audience", () => {
    test("is every member when All members is among its groups, whatever else is", () => {
        expect(audienceLabel([ALL_MEMBERS])).toBe("All members");
        expect(audienceLabel([ALL_MEMBERS, FAMILY])).toBe("All members");
        expect(audienceSentence([FAMILY, ALL_MEMBERS], "Kite")).toBe(
            "All members can see and download Kite.",
        );
    });

    test("is its groups' members, any one group being enough", () => {
        expect(audienceLabel([FAMILY, TESTERS])).toBe("Family, Beta Testers");
        expect(audienceSentence([FAMILY, TESTERS], "Kite")).toBe(
            "Members of Family or Beta Testers can see and download Kite.",
        );
    });

    test("is administrators alone when the app has no group", () => {
        expect(audienceLabel([])).toBe("Administrators only");
        expect(audienceSentence([], "Kite")).toBe("Only administrators can see and download Kite.");
    });

    test("needs the groups the API gives administrators", () => {
        expect(appGroups({ id: "a1", groups: [FAMILY] })).toEqual([FAMILY]);
        expect(() => appGroups({ id: "a1", groups: null })).toThrow(/a1/);
    });
});

describe("groupSize", () => {
    test("counts a group's addresses and apps", () => {
        expect(groupSize({ memberCount: 1, appCount: 0 })).toBe("1 address · 0 apps");
        expect(groupSize({ memberCount: 12, appCount: 1 })).toBe("12 addresses · 1 app");
    });
});

describe("deleting a group", () => {
    const lantern = { id: "a1", name: "Lantern", soleGroup: true };
    const kite = { id: "a2", name: "Kite", soleGroup: false };
    const boxie = { id: "a3", name: "Boxie", soleGroup: true };

    test("warns how many apps lose it and names each one left to administrators", () => {
        expect(deletionWarning([lantern, kite])).toEqual([
            "It’s removed from 2 apps. Members who could download them only through this group lose them at once.",
            "It’s the only group of Lantern, which becomes available to administrators only. It doesn’t fall back to All members.",
        ]);
        expect(deletionWarning([lantern, kite, boxie])[1]).toBe(
            "It’s the only group of Lantern and Boxie, which become available to administrators only. They don’t fall back to All members.",
        );
    });

    test("warns of nothing an app loses when no app names it", () => {
        expect(deletionWarning([])).toEqual(["No app names it, so no one loses an app."]);
        expect(deletionWarning([kite])).toHaveLength(1);
    });

    test("reports the apps it left to administrators", () => {
        expect(deletionReport({ name: "Early Birds", administratorOnly: [] })).toBe(
            "Early Birds was deleted.",
        );
        expect(deletionReport({ name: "Early Birds", administratorOnly: ["Lantern"] })).toBe(
            "Early Birds was deleted. Lantern is now available to administrators only.",
        );
        expect(
            deletionReport({ name: "Early Birds", administratorOnly: ["Lantern", "Boxie"] }),
        ).toBe(
            "Early Birds was deleted. Lantern and Boxie are now available to administrators only.",
        );
    });
});

describe("groupRefusal", () => {
    test("says why the server refused a group change", () => {
        expect(groupRefusal({ code: "group.name-taken", title: "Conflict" })).toBe(
            "Another group already has this name. Names must differ by more than capitalization.",
        );
        expect(groupRefusal({ code: "member.not-found" }, "nobody@example.test")).toBe(
            "nobody@example.test isn’t on the allow list. Add it under Members first.",
        );
        expect(groupRefusal({ code: "member.disabled" }, "gone@example.test")).toBe(
            "gone@example.test was removed from the server, so it can’t be in a group.",
        );
        expect(groupRefusal({ code: "app.all-members-required" })).toBe(
            "pkg must keep All members: members install every other app through it.",
        );
        expect(groupRefusal({ code: "app.all-members-combined", title: "Conflict" })).toBe(
            "All members can’t be combined with other groups: it already holds everyone in them.",
        );
    });

    test("passes on any other problem's own words", () => {
        expect(groupRefusal({ code: "request.invalid", detail: "The name is too long." })).toBe(
            "The name is too long.",
        );
    });
});

describe("choosing an app's audience", () => {
    test("reads all members from any groups that include All members", () => {
        expect(audienceOf([ALL_MEMBERS])).toBe("all-members");
        expect(audienceOf([FAMILY, ALL_MEMBERS])).toBe("all-members");
        expect(audienceOf([FAMILY])).toBe("groups");
        expect(audienceOf([])).toBe("administrators");
    });

    test("sends All members alone, whatever groups are checked", () => {
        expect(audienceGroupIds("all-members", ["g1"])).toEqual({ groupIds: ["all-members"] });
    });

    test("sends the checked custom groups, at least one", () => {
        expect(audienceGroupIds("groups", ["g1", "g2"])).toEqual({ groupIds: ["g1", "g2"] });
        expect(audienceGroupIds("groups", [])).toEqual({
            error: "Check at least one group, or choose another option.",
        });
    });

    test("sends no group for administrators only, whatever groups are checked", () => {
        expect(audienceGroupIds("administrators", ["g1"])).toEqual({ groupIds: [] });
    });

    test("needs one of the three", () => {
        expect(audienceGroupIds("", [])).toEqual({ error: "Choose who can download it." });
    });
});

describe("adding an app to a group", () => {
    test("to a custom group keeps the app's other custom groups", () => {
        expect(groupsAfterAdding([FAMILY], TESTERS)).toEqual({
            groupIds: ["g1", "g2"],
            leaves: [],
        });
        expect(groupsAfterAdding([], TESTERS)).toEqual({ groupIds: ["g2"], leaves: [] });
    });

    test("to a custom group takes the app from All members", () => {
        expect(groupsAfterAdding([ALL_MEMBERS], TESTERS)).toEqual({
            groupIds: ["g2"],
            leaves: [ALL_MEMBERS],
        });
    });

    test("to All members takes the app out of its custom groups", () => {
        expect(groupsAfterAdding([FAMILY, TESTERS], ALL_MEMBERS)).toEqual({
            groupIds: ["all-members"],
            leaves: [FAMILY, TESTERS],
        });
        expect(groupsAfterAdding([], ALL_MEMBERS)).toEqual({
            groupIds: ["all-members"],
            leaves: [],
        });
    });
});

describe("changing one group of an app", () => {
    test("saves at once when the app keeps its other groups", () => {
        expect(appGroupChange([FAMILY], TESTERS, "add", [])).toEqual({
            groupIds: ["g1", "g2"],
            ask: [],
        });
        expect(appGroupChange([FAMILY, TESTERS], TESTERS, "remove", [])).toEqual({
            groupIds: ["g1"],
            ask: [],
        });
    });

    test("asks before an addition takes the app out of other groups", () => {
        expect(appGroupChange([ALL_MEMBERS], TESTERS, "add", [])).toEqual({
            groupIds: ["g2"],
            ask: [ALL_MEMBERS],
        });
        expect(appGroupChange([ALL_MEMBERS], TESTERS, "add", ["all-members"])).toEqual({
            groupIds: ["g2"],
            ask: [],
        });
    });

    test("asks again when the groups the app would leave are not the ones agreed to", () => {
        expect(appGroupChange([FAMILY, TESTERS], ALL_MEMBERS, "add", ["g1"]).ask).toEqual([
            FAMILY,
            TESTERS,
        ]);
        expect(appGroupChange([TESTERS, FAMILY], ALL_MEMBERS, "add", ["g1", "g2"]).ask).toEqual([]);
    });

    test("asks before a removal leaves the app to administrators", () => {
        expect(appGroupChange([TESTERS], TESTERS, "remove", [])).toEqual({
            groupIds: [],
            ask: [TESTERS],
        });
        expect(appGroupChange([TESTERS], TESTERS, "remove", ["g2"])).toEqual({
            groupIds: [],
            ask: [],
        });
    });
});
