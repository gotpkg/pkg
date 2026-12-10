import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";

import { testContext } from "../../test/context";
import { seedDevice } from "../../test/devices";
import { seedMember } from "../../test/members";
import { deviceEnrollments } from "../db/provisioning";
import { signedContent } from "../ipa/cms";
import { isDict, parsePlist, type PlistDict, stringAt, stringsAt } from "../plist/plist";
import {
    profileSigningEcCertificate,
    profileSigningEcKey,
    profileSigningCa,
} from "../testing/fixtures/profile-signing";
import { hashSecret } from "../tokens";
import { createDeviceEnrollment, getDeviceEnrollmentProfile } from "./enrollments";

const minute = 60_000;

function profileDict(bytes: Uint8Array): PlistDict {
    const value = parsePlist(bytes);
    if (!isDict(value)) throw new Error("The profile is not a dictionary.");
    return value;
}

function payloadContent(profile: PlistDict): PlistDict {
    const content = profile.get("PayloadContent");
    if (!isDict(content)) throw new Error("The profile has no PayloadContent.");
    return content;
}

describe("createDeviceEnrollment", () => {
    it("starts an enrollment that expires after the enrollment lifetime, keeping only the challenge's hash", async () => {
        const context = await testContext();
        const sam = await seedMember(context, "sam@example.com");

        const enrollment = await createDeviceEnrollment(context, sam, { returnTo: "settings" });

        expect(enrollment.id).toMatch(/^enr_/);
        expect(enrollment.expiresAt).toEqual(new Date(context.clock.now().getTime() + 15 * minute));
        const [row] = await context.persistence.db
            .select()
            .from(deviceEnrollments)
            .where(eq(deviceEnrollments.id, enrollment.id));
        expect(row).toMatchObject({
            memberId: sam.memberId,
            returnTo: "settings",
            completedAt: null,
        });
        const profile = await getDeviceEnrollmentProfile(context, sam, enrollment.id);
        const challenge = stringAt(payloadContent(profileDict(profile.bytes)), "Challenge") ?? "";
        expect(row?.challengeHash).toBe(await hashSecret(context.sha256, challenge));
        expect(JSON.stringify(row)).not.toContain(challenge);
    });

    it("returns to the home page unless told otherwise", async () => {
        const context = await testContext();
        const sam = await seedMember(context, "sam@example.com");
        const enrollment = await createDeviceEnrollment(context, sam, {});
        expect(enrollment.returnTo).toBe("home");
    });

    it("refuses once the member has as many devices as the server allows", async () => {
        const context = await testContext({}, { PKG_SERVER_DEVICE_LIMIT: "2" });
        const sam = await seedMember(context, "sam@example.com");
        await seedDevice(context, sam);
        await createDeviceEnrollment(context, sam, {});
        await seedDevice(context, sam);

        await expect(createDeviceEnrollment(context, sam, {})).rejects.toMatchObject({
            code: "device.limit-reached",
        });
    });
});

describe("getDeviceEnrollmentProfile", () => {
    it("is an unsigned Profile Service profile asking for the device's attributes", async () => {
        const context = await testContext();
        const sam = await seedMember(context, "sam@example.com");
        const enrollment = await createDeviceEnrollment(context, sam, {});

        const profile = await getDeviceEnrollmentProfile(context, sam, enrollment.id);

        expect(profile.filename).toMatch(/\.mobileconfig$/);
        const dict = profileDict(profile.bytes);
        expect(stringAt(dict, "PayloadType")).toBe("Profile Service");
        expect(dict.get("PayloadVersion")).toBe(1);
        expect(stringAt(dict, "PayloadIdentifier")).toBe("com.example.server.pkg.enrollment");
        expect(stringAt(dict, "PayloadUUID")).toMatch(
            /^[0-9A-F]{8}(-[0-9A-F]{4}){3}-[0-9A-F]{12}$/,
        );
        for (const key of ["PayloadDisplayName", "PayloadDescription", "PayloadOrganization"]) {
            expect(stringAt(dict, key)).toContain("server.example.com");
        }
        const content = payloadContent(dict);
        expect(stringAt(content, "URL")).toBe(
            "https://server.example.com/api/device-enrollments/responses",
        );
        expect(stringsAt(content, "DeviceAttributes")).toEqual([
            "UDID",
            "PRODUCT",
            "VERSION",
            "DEVICE_NAME",
        ]);
        expect(stringAt(content, "Challenge")).toMatch(/^[A-Za-z0-9_-]{43}$/);
    });

    it("serves the same profile again until the enrollment ends, and another for another enrollment", async () => {
        const context = await testContext();
        const sam = await seedMember(context, "sam@example.com");
        const first = await createDeviceEnrollment(context, sam, {});
        const second = await createDeviceEnrollment(context, sam, {});

        const once = await getDeviceEnrollmentProfile(context, sam, first.id);
        const again = await getDeviceEnrollmentProfile(context, sam, first.id);
        const other = await getDeviceEnrollmentProfile(context, sam, second.id);

        expect(again.bytes).toEqual(once.bytes);
        const challengeOf = (bytes: Uint8Array) =>
            stringAt(payloadContent(profileDict(bytes)), "Challenge");
        expect(challengeOf(other.bytes)).not.toBe(challengeOf(once.bytes));
        expect(stringAt(profileDict(other.bytes), "PayloadUUID")).not.toBe(
            stringAt(profileDict(once.bytes), "PayloadUUID"),
        );
    });

    it("is signed when the server has a profile-signing certificate", async () => {
        const context = await testContext(
            {},
            {
                PKG_SERVER_PROFILE_SIGNING_CERTIFICATE:
                    profileSigningEcCertificate + profileSigningCa,
                PKG_SERVER_PROFILE_SIGNING_KEY: profileSigningEcKey,
            },
        );
        const sam = await seedMember(context, "sam@example.com");
        const enrollment = await createDeviceEnrollment(context, sam, {});

        const profile = await getDeviceEnrollmentProfile(context, sam, enrollment.id);

        const dict = profileDict(signedContent(profile.bytes));
        expect(stringAt(dict, "PayloadType")).toBe("Profile Service");
    });

    it("is found only for its own member", async () => {
        const context = await testContext();
        const sam = await seedMember(context, "sam@example.com");
        const kim = await seedMember(context, "kim@example.com");
        const enrollment = await createDeviceEnrollment(context, sam, {});

        for (const id of [enrollment.id, "enr_unknown"]) {
            await expect(getDeviceEnrollmentProfile(context, kim, id)).rejects.toMatchObject({
                code: "enrollment.not-found",
            });
        }
    });

    it("is refused once the enrollment expired", async () => {
        const context = await testContext();
        const sam = await seedMember(context, "sam@example.com");
        const enrollment = await createDeviceEnrollment(context, sam, {});
        context.clock.advance(15 * minute);

        await expect(getDeviceEnrollmentProfile(context, sam, enrollment.id)).rejects.toMatchObject(
            {
                code: "enrollment.expired",
            },
        );
    });

    it("is refused once the enrollment completed", async () => {
        const context = await testContext();
        const sam = await seedMember(context, "sam@example.com");
        const enrollment = await createDeviceEnrollment(context, sam, {});
        await context.persistence.db
            .update(deviceEnrollments)
            .set({ completedAt: context.clock.now() })
            .where(eq(deviceEnrollments.id, enrollment.id));

        await expect(getDeviceEnrollmentProfile(context, sam, enrollment.id)).rejects.toMatchObject(
            {
                code: "enrollment.used",
            },
        );
    });
});
