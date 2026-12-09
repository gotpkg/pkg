import { describe, expect, it } from "vitest";

import { testContext } from "../../test/context";
import { seedMember } from "../../test/members";
import { collectBytes } from "../streams/streams";
import { fixtureJpeg, fixturePng } from "../testing/fixtures/images";
import {
    getMemberProfile,
    initialsOf,
    readProfileImage,
    removeProfileImage,
    renameMember,
    setDeviceEnrollmentSkipped,
    setProfileImage,
} from "./profile";
import { removeMember } from "./removal";

function body(bytes: Uint8Array) {
    return { length: bytes.length, body: new Blob([bytes.slice()]).stream() };
}

describe("member profiles", () => {
    it("renames a member, trimming the name and refusing an empty one", async () => {
        const context = await testContext();
        const member = await seedMember(context, "member@example.com");
        expect((await renameMember(context, member.memberId, "  Ada Lovelace ")).name).toBe(
            "Ada Lovelace",
        );
        await expect(renameMember(context, member.memberId, "   ")).rejects.toMatchObject({
            code: "member.name-required",
        });
        expect(initialsOf("Ada Lovelace")).toBe("AL");
        expect(initialsOf("ada")).toBe("A");
        expect(initialsOf("Ada King Lovelace")).toBe("AL");
    });

    it("remembers whether the member said their iPhone is already registered", async () => {
        const context = await testContext();
        const member = await seedMember(context, "member@example.com");
        expect((await getMemberProfile(context, member.memberId))?.deviceEnrollmentSkipped).toBe(
            false,
        );

        const skipped = await setDeviceEnrollmentSkipped(context, member.memberId, true);

        expect(skipped.deviceEnrollmentSkipped).toBe(true);
        expect(skipped.name).toBe(member.name);
        const offered = await setDeviceEnrollmentSkipped(context, member.memberId, false);
        expect(offered.deviceEnrollmentSkipped).toBe(false);
        await expect(
            setDeviceEnrollmentSkipped(context, "mem_unknown", true),
        ).rejects.toMatchObject({ code: "member.not-found" });
    });

    it("stores an image without its metadata, replaces it, and removes it", async () => {
        const context = await testContext();
        const member = await seedMember(context, "member@example.com");
        const jpeg = await setProfileImage(context, member.memberId, body(fixtureJpeg()));
        expect(jpeg).toMatchObject({
            contentType: "image/jpeg",
            size: fixtureJpeg(64, 64, false).length,
        });
        const stored = await readProfileImage(context, member.memberId);
        expect(await collectBytes(stored.body, 1 << 20)).toEqual(fixtureJpeg(64, 64, false));
        await setProfileImage(context, member.memberId, body(fixturePng()));
        expect((await getMemberProfile(context, member.memberId))?.image?.contentType).toBe(
            "image/png",
        );
        expect(context.storage.objects.size).toBe(1);
        await removeProfileImage(context, member.memberId);
        expect(context.storage.objects.size).toBe(0);
        await expect(readProfileImage(context, member.memberId)).rejects.toMatchObject({
            code: "image.not-found",
        });
    });

    it("refuses an image whose declared length is over the bound before reading it", async () => {
        const context = await testContext({ profileImageMaxBytes: 100 });
        const member = await seedMember(context, "member@example.com");
        await expect(
            setProfileImage(context, member.memberId, body(fixtureJpeg())),
        ).rejects.toMatchObject({
            code: "image.too-large",
        });
        const lying = { length: 10, body: new Blob([fixtureJpeg().slice()]).stream() };
        await expect(setProfileImage(context, member.memberId, lying)).rejects.toMatchObject({
            code: "image.too-large",
        });
    });

    it("deletes the image with the account and hides disabled members", async () => {
        const context = await testContext();
        const admin = await seedMember(context, "admin@example.com", "administrator");
        const member = await seedMember(context, "member@example.com");
        await setProfileImage(context, member.memberId, body(fixturePng()));
        await removeMember(context, admin, "member@example.com");
        expect(context.storage.objects.size).toBe(0);
        expect(await getMemberProfile(context, member.memberId)).toBeNull();
        await expect(readProfileImage(context, member.memberId)).rejects.toMatchObject({
            code: "member.not-found",
        });
    });
});
